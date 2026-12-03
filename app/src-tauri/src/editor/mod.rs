//! The code editor's commands, ported from Whisk: files, project search, language servers, terminals and
//! one-off commands such as a language server's install.
//!
//! Debug adapters speak the same framing as language servers, so they run through `lsp.rs`; git for the
//! gutter marks and blame goes through the Git module's `git.exec`. What is shared with the standalone Whisk
//! editor (`~/.whisk` and its settings file) is in `whisk.rs`.

mod appimage;
mod files;
mod lsp;
mod pty;
mod search;
pub(crate) mod system;
mod walk;
mod whisk;

pub use system::open_with_desktop;

/// What a second launch was asked to open (`voxbase <folder> <file>:<line>:<col>`), for the single-instance
/// handler in lib.rs to send to the window as an `editor-open-args` event.
pub fn open_args(argv: Vec<String>, cwd: &str) -> system::OpenArgs {
    system::parse_args(argv.into_iter().skip(1), std::path::Path::new(cwd))
}

use std::sync::Arc;

use anyhow::Result;
use serde::Deserialize;
use serde_json::Value;

use crate::backend::{Ctx, args, done, reply, unknown};

/// What the module keeps between commands: the processes it has started.
pub struct State {
    servers: lsp::Servers,
    terminals: pty::Terminals,
    commands: system::Commands,
}

impl State {
    pub fn new(_ctx: &Arc<Ctx>) -> Result<Self> {
        system::record_install_path();
        Ok(Self {
            servers: lsp::Servers::default(),
            terminals: pty::Terminals::default(),
            commands: system::Commands::default(),
        })
    }
}

#[derive(Deserialize)]
struct PathArg {
    path: String,
}

#[derive(Deserialize)]
struct RootArg {
    root: String,
}

#[derive(Deserialize)]
struct IdArg {
    id: u32,
}

#[derive(Deserialize)]
struct WriteArgs {
    path: String,
    content: String,
}

#[derive(Deserialize)]
struct RenameArgs {
    from: String,
    to: String,
}

#[derive(Deserialize)]
struct TypeArgs {
    root: String,
    names: Vec<String>,
    extensions: Vec<String>,
}

#[derive(Deserialize)]
struct SearchArgs {
    options: search::SearchOptions,
}

#[derive(Deserialize)]
struct LspStartArgs {
    command: String,
    #[serde(default)]
    args: Vec<String>,
    root: String,
}

#[derive(Deserialize)]
struct LspSendArgs {
    id: u32,
    message: String,
}

#[derive(Deserialize)]
struct PtyWriteArgs {
    id: u32,
    data: String,
}

#[derive(Deserialize)]
struct PtyResizeArgs {
    id: u32,
    cols: u16,
    rows: u16,
}

#[derive(Deserialize)]
struct ProgramArg {
    program: String,
}

#[derive(Deserialize)]
struct UrlArg {
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunArgs {
    id: u32,
    command_line: String,
    #[serde(default)]
    cwd: Option<String>,
}

#[derive(Deserialize)]
struct LogArgs {
    line: String,
}

#[derive(Deserialize)]
struct TerminalArgs {
    cwd: String,
    args: Vec<String>,
}

#[derive(Deserialize)]
struct TempArgs {
    name: String,
    content: String,
}

#[derive(Deserialize)]
struct NameArg {
    name: String,
}

#[derive(Deserialize)]
struct SettingsPatch {
    values: serde_json::Map<String, Value>,
}

fn folder_path(name: &str) -> Result<Value> {
    reply(whisk::folder(name)?.to_string_lossy().into_owned())
}

pub fn dispatch(ctx: &Arc<Ctx>, state: &State, command: &str, value: Value) -> Result<Value> {
    match command {
        "listDir" => reply(files::list_dir(&args::<PathArg>(value)?.path)?),
        "readText" => reply(files::read_text(&args::<PathArg>(value)?.path)?),
        "writeText" => {
            let file: WriteArgs = args(value)?;
            files::write_text(&file.path, &file.content)?;
            done()
        }
        "createFile" => {
            files::create_file(&args::<PathArg>(value)?.path)?;
            done()
        }
        "createDir" => {
            files::create_dir(&args::<PathArg>(value)?.path)?;
            done()
        }
        "rename" => {
            let change: RenameArgs = args(value)?;
            files::rename(&change.from, &change.to)?;
            done()
        }
        "remove" => {
            files::remove(&args::<PathArg>(value)?.path)?;
            done()
        }
        "pathState" => reply(files::path_state(&args::<PathArg>(value)?.path)),
        "listFiles" => reply(files::list_files(&args::<RootArg>(value)?.root)),
        "findTypeDefinitions" => {
            let wanted: TypeArgs = args(value)?;
            reply(files::find_type_definitions(&wanted.root, wanted.names, &wanted.extensions)?)
        }

        "searchProject" => reply(search::run_search(args::<SearchArgs>(value)?.options)?),
        "indexSymbols" => reply(search::run_index(&args::<RootArg>(value)?.root)),

        "lspStart" => {
            let server: LspStartArgs = args(value)?;
            reply(state.servers.start(ctx, &server.command, &server.args, &server.root)?)
        }
        "lspSend" => {
            let message: LspSendArgs = args(value)?;
            state.servers.send(message.id, &message.message)?;
            done()
        }
        "lspStop" => {
            state.servers.stop(args::<IdArg>(value)?.id);
            done()
        }

        "ptySpawn" => reply(state.terminals.spawn(ctx, args::<pty::Launch>(value)?)?),
        "ptyWrite" => {
            let input: PtyWriteArgs = args(value)?;
            state.terminals.write(input.id, &input.data)?;
            done()
        }
        "ptyResize" => {
            let size: PtyResizeArgs = args(value)?;
            state.terminals.resize(size.id, size.cols, size.rows)?;
            done()
        }
        "ptyKill" => {
            state.terminals.kill(args::<IdArg>(value)?.id);
            done()
        }

        "which" => reply(
            system::find_program(&args::<ProgramArg>(value)?.program).map(|path| path.to_string_lossy().into_owned()),
        ),
        "refreshPath" => {
            system::refresh_path();
            done()
        }
        "openExternal" => {
            system::open_with_desktop(&args::<UrlArg>(value)?.url)?;
            done()
        }
        "openPath" => {
            system::open_with_desktop(&args::<PathArg>(value)?.path)?;
            done()
        }
        "runCommand" => {
            let run: RunArgs = args(value)?;
            state.commands.run(ctx, run.id, &run.command_line, run.cwd.as_deref())?;
            done()
        }
        "killCommand" => {
            state.commands.kill(args::<IdArg>(value)?.id)?;
            done()
        }
        "appendLog" => {
            system::append_log(&whisk::folder("logs")?, &args::<LogArgs>(value)?.line)?;
            done()
        }
        "openInTerminal" => {
            let run: TerminalArgs = args(value)?;
            system::open_in_terminal(&run.cwd, &run.args)?;
            done()
        }
        "writeTemp" => {
            let file: TempArgs = args(value)?;
            reply(system::write_temp(&file.name, &file.content)?)
        }
        "pluginsDir" => folder_path("plugins"),
        "debuggersDir" => folder_path("debuggers"),
        "bundledPath" => reply(system::bundled_path(&args::<NameArg>(value)?.name)?),
        "copyDir" => {
            let copy: RenameArgs = args(value)?;
            system::copy_dir(&copy.from, &copy.to)?;
            done()
        }
        "removeFile" => {
            system::remove_file(&args::<PathArg>(value)?.path)?;
            done()
        }
        "startupArgs" => {
            let cwd = std::env::current_dir().unwrap_or_default();
            reply(system::parse_args(std::env::args().skip(1), &cwd))
        }

        "settingsRead" => {
            let path = whisk::settings_path()?;
            // The first time, the file starts from what Whisk itself has saved.
            whisk::seed_settings(&path, whisk::whisk_local_storage(), &ctx.home.join("editor").join("seed"));
            reply(whisk::read_settings(&path))
        }
        "settingsStamp" => reply(whisk::modified(&whisk::settings_path()?)),
        "settingsWrite" => {
            reply(whisk::write_settings(&whisk::settings_path()?, args::<SettingsPatch>(value)?.values)?)
        }
        _ => unknown("editor", command),
    }
}
