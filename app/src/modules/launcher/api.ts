// The Voxear module's commands, typed. Long ones report through events carrying an id chosen here.

import { open } from '@tauri-apps/plugin-dialog'
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener'
import { call, inTauri, listen } from '../../lib/backend'
import { prompt, toast } from '../../shell/store'

export type ReleaseChannel = 'stable' | 'beta' | 'nightly'

export interface AppInfo {
  /** The Voxear Launcher version the core was taken from. */
  version: string
  platform: string
  /** The folder shared with the Voxear Launcher. */
  home: string
  userHome: string
  settingsFile: string
  defaultLocation: string
}

export interface Install {
  version: string
  channel: ReleaseChannel
  path: string
  located: boolean
  missing: boolean
  installed: string | null
  /** Optional parts, such as the manual and the Dedicated Server: what's in the install, and what its release offers. */
  modules: InstallModule[]
  /** The custom releases it was installed from, by name; null for the official ones. */
  source: string | null
}

/** The optional parts of an install. */
export type ModuleName = 'manual' | 'server'

export interface InstallModule {
  name: ModuleName
  title: string
  installed: boolean
  /** The release offers it, so it can be added. */
  available: boolean
}

/** An optional part of a release, such as the manual. */
export interface Module {
  name: ModuleName
  title: string
  size: number
}

export interface Release {
  version: string
  channel: ReleaseChannel
  published: string
  notes: string | null
  size: number
  installed: boolean
  needsNewerLauncher: boolean
  modules: Module[]
  /** The custom releases that publish it, by name; null for the official ones. */
  source: string | null
}

/** One release list: the official releases, or custom ones such as a fork's. */
export interface ReleaseSource {
  name: string
  url: string
  official: boolean
  /** `stale` is the saved copy, shown because a fresh one couldn't be fetched. */
  state: 'listed' | 'stale' | 'unpublished' | 'failed'
  /** Why it couldn't be read, or why the saved copy is shown. */
  error: string | null
}

export interface Releases {
  /** Every release list, the official one first. */
  sources: ReleaseSource[]
  /** The releases of every list, newest first. */
  releases: Release[]
  /** Whether nightly builds are shown. */
  nightlies: boolean
}

/** Someone else's engine releases, as the settings file keeps them. */
export interface CustomReleases {
  name: string
  url: string
  key?: string
}

/** Custom releases just added, and how many releases they have; null when nothing is published there yet. */
export interface AddedReleases {
  name: string
  url: string
  releases: number | null
}

export type Progress =
  | { phase: 'downloading'; done: number; total: number }
  | { phase: 'verifying' }
  | { phase: 'unpacking'; done: number; total: number }
  | { phase: 'finishing' }

export type ProjectStatus =
  | { kind: 'ready' }
  | { kind: 'engineMissing'; version: string }
  | { kind: 'unpinned' }
  | { kind: 'missing' }
  | { kind: 'unreadable'; reason: string }

export interface Project {
  path: string
  name: string
  engine: string | null
  status: ProjectStatus
  favourite: boolean
  added: string
  opened: string | null
}

export interface Choice {
  id: string
  name: string
  description: string
}

export interface Template extends Choice {
  thumbnail?: string
  setup: string[]
}

export interface Offer {
  format: number
  templates: Template[]
  setup: Choice[]
  ides: Choice[]
}

export interface NewProjectForm {
  name: string
  location: string
  template: string
  setup: string[] | null
  ide: string | null
  git: boolean
  modding: boolean
  steamAppId: number | null
}

/** The settings file shared with the Voxear Launcher, as stored. */
export interface Settings {
  /** Unset, nightlies show once one is installed. */
  nightlies?: boolean
  custom_releases?: CustomReleases[]
  trusted_keys?: string[]
  project_location?: string
  /** The Voxear Launcher's own update channel: not shown here, and kept as it is. */
  launcher_channel?: 'stable' | 'beta'
}

/** Which way a project would move: `current` is the version it is on. */
export type Direction = 'pin' | 'upgrade' | 'downgrade' | 'current'

export interface UpgradeChoice {
  version: string
  channel: ReleaseChannel
  direction: Direction
  missing: boolean
}

export interface UpgradeChoices {
  name: string
  current: string | null
  choices: UpgradeChoice[]
}

export interface ReleaseNote {
  version: string
  notes: string
}

export type UpgradeEvent =
  | { kind: 'backingUp'; done: number; total: number }
  | { kind: 'step'; message: string }
  | { kind: 'change'; message: string }

export interface Backup {
  archive: string
  project: string
  path: string
  from: string | null
  to: string
  created: string
  size: number
  files: number
  skipped: string[]
  changes: string[]
}

export interface UpgradeReport {
  from: string | null
  to: string
  backup: Backup
  changes: string[]
  /** Whether the engine's own `vox upgrade` ran; when it didn't, only the pin changed. */
  migrated: boolean
}

let nextId = 1

/** Runs a command that reports as it goes: `event` payloads with this run's id go to `on`. */
async function streamed<T, P>(command: string, args: object, event: string, on: (payload: P) => void): Promise<T> {
  const id = `${Date.now().toString(36)}-${nextId++}`
  const stop = listen<P & { id: string }>(event, (payload) => {
    if (payload.id === id) on(payload)
  })
  try {
    return await call<T>(command, { ...args, id })
  } finally {
    stop()
  }
}

const progressTo = (onProgress: (progress: Progress) => void) => (payload: { progress: Progress }) => onProgress(payload.progress)

export const api = {
  info: () => call<AppInfo>('launcher.info'),
  listInstalls: () => call<Install[]>('launcher.listInstalls'),
  listReleases: () => call<Releases>('launcher.listReleases'),
  /** From the release list called `source`, or whichever list publishes the version when it is null. Null when cancelled. */
  install: (version: string, source: string | null, without: ModuleName[], onProgress: (progress: Progress) => void) =>
    streamed<Install | null, { progress: Progress }>('launcher.install', { version, source, without }, 'launcher-progress', progressTo(onProgress)),
  /** Null when cancelled. */
  addModule: (version: string, name: ModuleName, onProgress: (progress: Progress) => void) =>
    streamed<true | null, { progress: Progress }>('launcher.addModule', { version, name }, 'launcher-progress', progressTo(onProgress)),
  removeModule: (version: string, name: ModuleName) => call('launcher.removeModule', { version, name }),
  /** `key` is the version being installed, or `<version>+<module>` for a module being added. */
  cancelInstall: (key: string) => call('launcher.cancelInstall', { key }),
  installFile: (path: string, onProgress: (progress: Progress) => void) =>
    streamed<Install, { progress: Progress }>('launcher.installFile', { path }, 'launcher-progress', progressTo(onProgress)),
  locate: (path: string) => call<Install>('launcher.locate', { path }),
  projectsUsing: (version: string) => call<string[]>('launcher.projectsUsing', { version }),
  uninstall: (version: string) => call<{ forgotten: boolean }>('launcher.uninstall', { version }),
  installSize: (path: string) => call<number>('launcher.installSize', { path }),
  listProjects: () => call<Project[]>('launcher.listProjects'),
  addProject: (path: string) => call<string>('launcher.addProject', { path }),
  removeProject: (path: string) => call('launcher.removeProject', { path }),
  setFavourite: (path: string, favourite: boolean) => call('launcher.setFavourite', { path, favourite }),
  openProject: (path: string) => call('launcher.openProject', { path }),
  describeNew: (version: string) => call<Offer>('launcher.describeNew', { version }),
  checkNewProject: (form: NewProjectForm) => call<string | null>('launcher.checkNewProject', { form }),
  createProject: (version: string, form: NewProjectForm, onStep: (step: string) => void) =>
    streamed<string, { step: string }>('launcher.createProject', { version, form }, 'launcher-step', (payload) => onStep(payload.step)),
  getSettings: () => call<Settings>('launcher.getSettings'),
  saveSettings: (settings: Settings) => call('launcher.saveSettings', { settings }),
  /** Reads someone else's releases, checks their signature, and lists them beside the official ones. */
  addCustomReleases: (address: string, name: string | null, key: string | null) =>
    call<AddedReleases>('launcher.addCustomReleases', { address, name, key }),
  removeCustomReleases: (name: string) => call('launcher.removeCustomReleases', { name }),
  upgradeChoices: (path: string) => call<UpgradeChoices>('launcher.upgradeChoices', { path }),
  releaseNotes: (from: string | null, to: string) => call<ReleaseNote[]>('launcher.releaseNotes', { from, to }),
  upgradeProject: (path: string, version: string, allowDowngrade: boolean, onEvent: (event: UpgradeEvent) => void) =>
    streamed<UpgradeReport, { event: UpgradeEvent }>('launcher.upgradeProject', { path, version, allowDowngrade }, 'launcher-upgrade', (payload) =>
      onEvent(payload.event)
    ),
  listBackups: (path: string | null) => call<Backup[]>('launcher.listBackups', { path }),
  restoreBackup: (archive: string) => call<string>('launcher.restoreBackup', { archive }),
  deleteBackup: (archive: string) => call('launcher.deleteBackup', { archive }),

  /** A folder picker in the window; in a browser, a path typed in. */
  pickFolder: async (title: string, defaultPath?: string): Promise<string | null> => {
    if (!inTauri) return typed(title, 'Folder', defaultPath)
    const picked = await open({ directory: true, title, defaultPath })
    return typeof picked === 'string' ? picked : null
  },
  pickFile: async (title: string, name: string, extensions: string[]): Promise<string | null> => {
    if (!inTauri) return typed(title, `${name} (.${extensions.join(', .')})`)
    const picked = await open({ title, filters: [{ name, extensions }] })
    return typeof picked === 'string' ? picked : null
  },
  reveal: async (path: string) => {
    if (inTauri) await revealItemInDir(path)
    else toast('info', path)
  },
  openUrl: async (url: string) => {
    if (inTauri) await openUrl(url)
    else window.open(url, '_blank', 'noopener')
  }
}

async function typed(title: string, label: string, value?: string): Promise<string | null> {
  const path = await prompt({ title, label, confirm: 'Choose', value, placeholder: 'A full path' })
  return path?.trim() || null
}
