//! The Voxear module's commands: engine versions, projects, backups and the launcher's settings. The work is in
//! `voxear_launcher`, which keeps the Voxear Launcher's own folder, so both apps show the same things.
//!
//! Commands that take a while (`install`, `installFile`, `addModule`, `createProject`, `upgradeProject`) take an
//! `id` the window chose and report under it through `launcher-progress`, `launcher-step` and `launcher-upgrade`.

mod dto;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result, anyhow};
use serde::Deserialize;
use serde_json::{Value, json};
use voxear_launcher::manifest::SIGNATURE_SUFFIX;
use voxear_launcher::new_project::{self, NewProject};
use voxear_launcher::sources::{self, Ambiguous};
use voxear_launcher::store::Cancelled;
use voxear_launcher::{
    Catalog, Install, InstallKind, Layout, Module, Platform, Progress, Registry, Removed, Selector, Settings, Source,
    Store, Version, backup, layout, project, upgrade,
};

use crate::backend::{Ctx, args, done, reply, unknown};
use dto::*;

/// Where the launcher's files are, and the cancel flags of running installs.
pub struct State {
    layout: Layout,
    /// `None` where Voxear isn't built; the module then answers every command with that.
    platform: Option<Platform>,
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl State {
    pub fn new(_ctx: &Arc<Ctx>) -> Result<Self> {
        Ok(Self { layout: Layout::from_env()?, platform: Platform::current(), cancels: Mutex::default() })
    }

    fn platform(&self) -> Result<Platform> {
        self.platform.ok_or_else(|| anyhow!("Voxear isn't built for this platform"))
    }

    fn store(&self) -> Result<Store> {
        Ok(Store::new(self.layout.clone(), self.platform()?))
    }

    fn settings(&self) -> Result<Settings> {
        Settings::load(&self.layout)
    }

    fn registry(&self) -> Result<Registry> {
        Registry::load(self.layout.projects_file())
    }

    /// Every release list, fetched and checked.
    fn catalog(&self, settings: &Settings) -> Result<Catalog> {
        Ok(Catalog::load(settings.sources()?, &self.layout))
    }

    fn installed(&self, version: &str) -> Result<Install> {
        self.store()?.get(&Version::parse(version)?)?.ok_or_else(|| anyhow!("Voxear {version} isn't installed"))
    }

    fn cancels(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<AtomicBool>>> {
        self.cancels.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn cancel_flag(&self, key: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.cancels().insert(key.to_owned(), flag.clone());
        flag
    }

    fn default_location(&self) -> PathBuf {
        match self.settings().unwrap_or_default().project_location {
            Some(location) => PathBuf::from(location),
            None => layout::user_home().join("VoxearProjects"),
        }
    }
}

#[derive(Deserialize)]
struct PathArg {
    path: String,
}

#[derive(Deserialize)]
struct VersionArg {
    version: String,
}

/// A running install: its version, or `<version>+<module>` for a module being added.
#[derive(Deserialize)]
struct KeyArg {
    key: String,
}

#[derive(Deserialize)]
struct NameArg {
    name: String,
}

#[derive(Deserialize)]
struct ArchiveArg {
    archive: String,
}

#[derive(Deserialize)]
struct InstallArgs {
    id: String,
    version: String,
    /// The release list to take it from, by name; left out, whichever list publishes it.
    #[serde(default)]
    source: Option<String>,
    /// The optional modules to leave out; left out, every module the release offers is installed.
    #[serde(default)]
    without: Vec<Module>,
}

#[derive(Deserialize)]
struct InstallFileArgs {
    id: String,
    path: String,
}

#[derive(Deserialize)]
struct ModuleArgs {
    #[serde(default)]
    id: String,
    version: String,
    name: Module,
}

#[derive(Deserialize)]
struct FavouriteArgs {
    path: String,
    favourite: bool,
}

#[derive(Deserialize)]
struct FormArgs {
    form: NewProjectForm,
}

#[derive(Deserialize)]
struct CreateArgs {
    id: String,
    version: String,
    form: NewProjectForm,
}

#[derive(Deserialize)]
struct SettingsArgs {
    settings: Settings,
}

#[derive(Deserialize)]
struct CustomArgs {
    address: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    key: Option<String>,
}

#[derive(Deserialize)]
struct NotesArgs {
    #[serde(default)]
    from: Option<String>,
    to: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpgradeArgs {
    id: String,
    path: String,
    version: String,
    #[serde(default)]
    allow_downgrade: bool,
}

#[derive(Deserialize)]
struct BackupsArgs {
    /// Only this project's backups; left out, everyone's.
    #[serde(default)]
    path: Option<String>,
}

pub fn dispatch(ctx: &Arc<Ctx>, state: &State, command: &str, value: Value) -> Result<Value> {
    match command {
        "info" => reply(AppInfo {
            version: voxear_launcher::launcher_version().to_string(),
            platform: state.platform.map(|platform| platform.to_string()).unwrap_or_default(),
            home: state.layout.root().display().to_string(),
            user_home: layout::user_home().display().to_string(),
            settings_file: state.layout.settings_file().display().to_string(),
            default_location: state.default_location().display().to_string(),
        }),

        "listInstalls" => reply(list_installs(state)?),
        "listReleases" => reply(list_releases(state)?),
        "install" => {
            let install: InstallArgs = args(value)?;
            let key = install.version.clone();
            let result = install_release(ctx, state, install);
            state.cancels().remove(&key);
            unless_cancelled(result)
        }
        "cancelInstall" => {
            if let Some(flag) = state.cancels().get(&args::<KeyArg>(value)?.key) {
                flag.store(true, Ordering::Relaxed);
            }
            done()
        }
        "installFile" => {
            let InstallFileArgs { id, path } = args(value)?;
            let signature_path = format!("{path}{SIGNATURE_SUFFIX}");
            let signature = std::fs::read_to_string(&signature_path)
                .with_context(|| format!("there's no signature next to it (expected {signature_path})"))?;
            let keys = state.settings()?.trusted_keys()?;
            let mut progress = progress_to(ctx, &id);
            reply(InstallDto::from(&state.store()?.install_archive(
                Path::new(&path),
                &signature,
                &keys,
                &mut progress,
            )?))
        }
        "locate" => {
            let path = args::<PathArg>(value)?.path;
            reply(InstallDto::from(&state.store()?.locate(Path::new(&path))?))
        }
        "projectsUsing" => {
            let version = Version::parse(&args::<VersionArg>(value)?.version)?;
            let names: Vec<String> =
                state.registry()?.using(&version).into_iter().map(|project| project.entry.name).collect();
            reply(names)
        }
        "uninstall" => {
            let removed = state.store()?.remove(&Version::parse(&args::<VersionArg>(value)?.version)?)?;
            reply(RemovedDto { forgotten: matches!(removed, Removed::Forgotten(_)) })
        }
        "installSize" => reply(folder_size(Path::new(&args::<PathArg>(value)?.path))),
        "addModule" => {
            let module: ModuleArgs = args(value)?;
            let key = format!("{}+{}", module.version, module.name.name());
            let result = add_module(ctx, state, module, &key);
            state.cancels().remove(&key);
            unless_cancelled(result)
        }
        "removeModule" => {
            let ModuleArgs { version, name, .. } = args(value)?;
            state.store()?.remove_module(&Version::parse(&version)?, name)?;
            done()
        }

        "listProjects" => {
            let installs = state.store()?.list()?;
            let projects: Vec<ProjectDto> =
                state.registry()?.projects(&installs).iter().map(ProjectDto::from).collect();
            reply(projects)
        }
        "addProject" => {
            let mut registry = state.registry()?;
            let name = registry.add(Path::new(&args::<PathArg>(value)?.path))?.name.clone();
            registry.save()?;
            reply(name)
        }
        "removeProject" => {
            let mut registry = state.registry()?;
            registry.remove(Path::new(&args::<PathArg>(value)?.path));
            registry.save()?;
            done()
        }
        "setFavourite" => {
            let FavouriteArgs { path, favourite } = args(value)?;
            let mut registry = state.registry()?;
            registry.set_favourite(Path::new(&path), favourite);
            registry.save()?;
            done()
        }
        "openProject" => {
            open_project(state, &args::<PathArg>(value)?.path)?;
            done()
        }

        "describeNew" => reply(new_project::describe(&state.installed(&args::<VersionArg>(value)?.version)?)?),
        // What's wrong with the name or the folder, if anything, while the form is filled in.
        "checkNewProject" => {
            let form = args::<FormArgs>(value)?.form;
            reply(NewProject::from(form).check(None).err().map(|error| format!("{error:#}")))
        }
        "createProject" => reply(create_project(ctx, state, args(value)?)?),

        "getSettings" => reply(state.settings()?),
        "saveSettings" => {
            let settings = args::<SettingsArgs>(value)?.settings;
            settings.check()?;
            settings.save(&state.layout)?;
            done()
        }
        "addCustomReleases" => reply(add_custom_releases(state, args(value)?)?),
        // Engines installed from them stay.
        "removeCustomReleases" => {
            let mut settings = state.settings()?;
            settings.remove_custom(&args::<NameArg>(value)?.name)?;
            settings.save(&state.layout)?;
            done()
        }

        "upgradeChoices" => {
            let path = args::<PathArg>(value)?.path;
            let info = project::ProjectInfo::read(&project::project_root(Path::new(&path)))?;
            let installs = state.store()?.list()?;
            let choices = installs.iter().map(|install| UpgradeChoiceDto::new(install, info.engine.as_ref())).collect();
            reply(UpgradeChoicesDto { name: info.name, current: info.engine.map(|v| v.to_string()), choices })
        }
        "releaseNotes" => reply(release_notes(state, args(value)?)?),
        "upgradeProject" => {
            let UpgradeArgs { id, path, version, allow_downgrade } = args(value)?;
            let target = state.installed(&version)?;
            let mut on_event =
                |event| ctx.emit("launcher-upgrade", json!({ "id": id, "event": UpgradeEventDto::from(event) }));
            let report = upgrade::upgrade(&state.layout, Path::new(&path), &target, allow_downgrade, &mut on_event)?;
            reply(UpgradeReportDto::from(&report))
        }
        "listBackups" => {
            let path = args::<BackupsArgs>(value)?.path.map(|path| project::project_root(Path::new(&path)));
            let backups: Vec<BackupDto> =
                backup::list(&state.layout, path.as_deref())?.iter().map(BackupDto::from).collect();
            reply(backups)
        }
        // Into a new folder beside the project, which joins the list.
        "restoreBackup" => {
            let archive = args::<ArchiveArg>(value)?.archive;
            let restored = backup::restore(&backup::find(&state.layout, Path::new(&archive))?)?;
            let mut registry = state.registry()?;
            registry.add(&restored)?;
            registry.save()?;
            reply(restored.display().to_string())
        }
        "deleteBackup" => {
            let archive = args::<ArchiveArg>(value)?.archive;
            backup::delete(&backup::find(&state.layout, Path::new(&archive))?)?;
            done()
        }
        _ => unknown("launcher", command),
    }
}

/// Sends an install's progress to the window under `id`.
fn progress_to<'a>(ctx: &'a Ctx, id: &'a str) -> impl FnMut(Progress) + 'a {
    move |step| ctx.emit("launcher-progress", json!({ "id": id, "progress": ProgressDto::from(step) }))
}

/// A cancelled install is no failure: the window gets `null` instead of what was installed.
fn unless_cancelled(result: Result<Value>) -> Result<Value> {
    match result {
        Err(error) if error.is::<Cancelled>() => Ok(Value::Null),
        other => other,
    }
}

fn list_installs(state: &State) -> Result<Vec<InstallDto>> {
    let platform = state.platform()?;
    // The saved release lists say which modules each version offers, without going online.
    let settings = state.settings()?;
    let catalog = Catalog::cached(settings.sources()?, &state.layout);
    let official = voxear_launcher::settings::official_url();
    let installs = state.store()?.list()?;
    Ok(installs
        .iter()
        .map(|install| {
            let release = catalog.of_install(install).map(|listed| listed.release);
            // Each part the release offers, and any the install has anyway, such as one an older archive carried.
            let modules = Module::ALL
                .into_iter()
                .filter_map(|module| {
                    let offered = release.and_then(|release| release.module(module, platform));
                    let installed = install.has_module(module);
                    (offered.is_some() || installed).then(|| InstallModuleDto {
                        name: module,
                        title: offered.map_or_else(|| module.title().to_owned(), |offered| offered.title.clone()),
                        installed,
                        available: offered.is_some() && install.kind == InstallKind::Managed,
                    })
                })
                .collect();
            let source = install.releases.as_deref().and_then(|url| settings.source_name(url, &official));
            InstallDto { modules, source, ..InstallDto::from(install) }
        })
        .collect())
}

fn list_releases(state: &State) -> Result<ReleasesDto> {
    let platform = state.platform()?;
    let settings = state.settings()?;
    let catalog = state.catalog(&settings)?;
    let installs = state.store()?.list()?;
    let releases = catalog
        .available(platform)
        .into_iter()
        .map(|listed| {
            let release = listed.release;
            let size = release.download(platform).map_or(0, |download| download.size);
            let installed = installs.iter().any(|install| install.version == release.version);
            let source = (!listed.source.official).then(|| listed.source.name.clone());
            ReleaseDto::new(release, platform, size, installed, source)
        })
        .collect();
    let sources = catalog.listings.iter().map(SourceDto::from).collect();
    Ok(ReleasesDto { sources, releases, nightlies: settings.nightlies_shown(&installs) })
}

fn install_release(ctx: &Ctx, state: &State, install: InstallArgs) -> Result<Value> {
    let InstallArgs { id, version, source, without } = install;
    let platform = state.platform()?;
    let catalog = state.catalog(&state.settings()?)?;
    let selector: Selector = version.parse()?;
    let listed = catalog.select(&selector, platform, source.as_deref()).map_err(choose_in_the_list)?;
    let listed = listed.ok_or_else(|| not_listed(&catalog, &version))?;
    let cancel = state.cancel_flag(&version);
    let mut progress = progress_to(ctx, &id);
    let (release, keys) = (listed.release, &listed.source.keys);
    let installed = state.store()?.install_without(release, listed.url, keys, &without, &mut progress, &cancel)?;
    reply(InstallDto::from(&installed))
}

/// Says where to choose when two release lists publish different engines as one version.
fn choose_in_the_list(error: anyhow::Error) -> anyhow::Error {
    match error.downcast_ref::<Ambiguous>() {
        Some(ambiguous) => anyhow!("{ambiguous}; choose one in Install a version"),
        None => error,
    }
}

/// Why a version wasn't found: not listed, or in a list that couldn't be read.
fn not_listed(catalog: &Catalog, version: &str) -> anyhow::Error {
    let unread: Vec<String> = catalog
        .listings
        .iter()
        .filter_map(|listing| match &listing.state {
            sources::ListingState::Failed(error) => Some(format!("{}: {error:#}", listing.source.name)),
            _ => None,
        })
        .collect();
    if unread.is_empty() {
        anyhow!("Voxear {version} isn't in the release lists")
    } else {
        anyhow!("Voxear {version} isn't in the release lists that could be read; couldn't read {}", unread.join("; "))
    }
}

/// Adds an optional part, such as the manual or the Dedicated Server, to an install: downloaded and checked like
/// the engine itself. Replies `true`, or `null` when it was cancelled.
fn add_module(ctx: &Ctx, state: &State, module: ModuleArgs, key: &str) -> Result<Value> {
    let ModuleArgs { id, version, name } = module;
    let install = state.installed(&version)?;
    let catalog = state.catalog(&state.settings()?)?;
    let listed = catalog
        .of_install(&install)
        .ok_or_else(|| anyhow!("Voxear {version} isn't in the release lists, so its {name} can't be found"))?;
    let cancel = state.cancel_flag(key);
    let mut progress = progress_to(ctx, &id);
    let (release, keys) = (listed.release, &listed.source.keys);
    state.store()?.add_module(release, name, listed.url, keys, &mut progress, &cancel)?;
    reply(true)
}

fn folder_size(path: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(path) else { return 0 };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => folder_size(&entry.path()),
            Ok(_) => entry.metadata().map(|meta| meta.len()).unwrap_or(0),
            Err(_) => 0,
        })
        .sum()
}

/// Opens a project in the editor of the engine version it is pinned to.
fn open_project(state: &State, path: &str) -> Result<()> {
    let root = project::project_root(Path::new(path));
    let info = project::ProjectInfo::read(&root)?;
    let version = info.engine.ok_or_else(|| anyhow!("{} isn't pinned to an engine version yet", info.name))?;
    let install = state
        .store()?
        .get(&version)?
        .filter(|install| !install.missing)
        .ok_or_else(|| anyhow!("{} needs Voxear {version}, which isn't installed", info.name))?;
    project::open(&install, &root)?;
    let mut registry = state.registry()?;
    registry.touch(&root)?;
    registry.save()
}

/// Creates a project with the engine version's own `vox new`, sending each step it reports, and adds it to the
/// list. Returns the project folder.
fn create_project(ctx: &Ctx, state: &State, create: CreateArgs) -> Result<String> {
    let CreateArgs { id, version, form } = create;
    let install = state.installed(&version)?;
    let project = NewProject::from(form);
    project.check(Some(&new_project::describe(&install)?))?;
    let mut on_step = |step: &str| ctx.emit("launcher-step", json!({ "id": id, "step": step }));
    let path = new_project::create(&install, &project, &mut on_step)?;

    let mut registry = state.registry()?;
    registry.add(&path)?;
    registry.save()?;
    let mut settings = state.settings()?;
    settings.project_location = Some(project.location.display().to_string());
    settings.save(&state.layout)?;
    Ok(path.display().to_string())
}

/// Lists someone else's engine releases beside the official ones, once they have been read and their signature
/// checked, so a wrong address or key shows at once. Saved straight away.
fn add_custom_releases(state: &State, custom: CustomArgs) -> Result<AddedReleasesDto> {
    let mut settings = state.settings()?;
    let added = settings.add_custom(&custom.address, custom.name.as_deref(), custom.key.as_deref())?.clone();
    let source: Option<Source> = settings.sources()?.into_iter().find(|source| source.name == added.name);
    let source = source.context("the releases were just added")?;
    let releases = sources::check(&source, &state.layout)?;
    settings.save(&state.layout)?;
    Ok(AddedReleasesDto { name: added.name, url: source.url, releases })
}

/// Release notes for the versions a project passes through. Empty, rather than an error, when the release list
/// can't be read: the notes are a nicety.
fn release_notes(state: &State, notes: NotesArgs) -> Result<Vec<ReleaseNoteDto>> {
    let from = notes.from.map(|version| Version::parse(&version)).transpose()?;
    let to = Version::parse(&notes.to)?;
    let catalog = state.catalog(&state.settings()?)?;
    // The notes come from the list that publishes the version moved to.
    let Some((_, loaded)) = catalog.loaded().find(|(_, loaded)| loaded.manifest.find(&to).is_some()) else {
        return Ok(Vec::new());
    };
    let notes = loaded.manifest.between(from.as_ref(), &to).into_iter().filter_map(|release| {
        release.notes.clone().map(|notes| ReleaseNoteDto { version: release.version.to_string(), notes })
    });
    Ok(notes.collect())
}
