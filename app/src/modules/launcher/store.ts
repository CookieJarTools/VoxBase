import { create } from 'zustand'
import { messageOf } from '../../lib/backend'
import { toast, useShell } from '../../shell/store'
import { api, type AppInfo, type Install, type ModuleName, type Progress, type Project, type Releases } from './api'

export type View = 'projects' | 'installs' | 'settings'

/** An install waiting or running. Installs run one at a time, as the core's lock requires. */
export interface Job {
  /** The version to install, the archive's path, or `<version>+<module>`. */
  key: string
  label: string
  kind: 'release' | 'file' | 'module'
  state: 'queued' | 'running' | 'failed'
  progress: Progress | null
  error?: string
  /** For a release: the optional modules to leave out. */
  without?: ModuleName[]
  /** For a release: the list to install it from, by name; unset, whichever list publishes it. */
  source?: string | null
  /** For a module: which version it goes into, which module, and what it's called. */
  version?: string
  module?: ModuleName
  title?: string
}

interface State {
  view: View
  info: AppInfo | null
  installs: Install[]
  projects: Project[]
  loaded: boolean
  releases: Releases | null
  releasesError: string | null
  releasesLoading: boolean
  jobs: Job[]
  newProject: { open: boolean; version?: string }
  installSheet: boolean
  /** A project to highlight once, such as one just created. */
  highlight: string | null
  /** The project whose engine version is being changed. */
  upgrading: Project | null
  /** The project whose backups are shown. */
  backupsOf: Project | null

  setView(view: View): void
  /** Loads everything the first time it is called; later calls wait for that same load. */
  init(): Promise<void>
  refresh(): Promise<void>
  loadReleases(): Promise<void>
  queueInstall(version: string, without?: ModuleName[], source?: string | null): void
  queueModule(version: string, name: ModuleName, title: string): void
  retryJob(key: string): void
  queueFile(path: string): void
  cancelJob(key: string): void
  dismissJob(key: string): void
  openNewProject(version?: string): void
  closeNewProject(): void
  setInstallSheet(open: boolean): void
  setHighlight(path: string | null): void
  openUpgrade(project: Project | null): void
  openBackups(project: Project | null): void
}

/** Brings the module to the front, for actions started from the palette or a toast while another one is. */
function toFront() {
  const shell = useShell.getState()
  if (shell.module !== 'launcher') shell.setModule('launcher')
}

/** True while the module is in front and none of the shell's own dialogs has the keyboard. */
export function hasKeyboard(): boolean {
  const shell = useShell.getState()
  return shell.module === 'launcher' && !shell.palette && !shell.confirmRequest && !shell.promptRequest && !shell.menu
}

let loading: Promise<void> | null = null

export const useLauncher = create<State>((set, get) => {
  const runQueue = async () => {
    const { jobs } = get()
    if (jobs.some((job) => job.state === 'running')) return
    const job = jobs.find((candidate) => candidate.state === 'queued')
    if (!job) return
    const drop = () => set((state) => ({ jobs: state.jobs.filter((j) => j.key !== job.key) }))
    const update = (patch: Partial<Job>) => set((state) => ({ jobs: state.jobs.map((j) => (j.key === job.key ? { ...j, ...patch } : j)) }))
    update({ state: 'running', progress: null })
    const onProgress = (progress: Progress) => update({ progress })
    try {
      // The back end answers null when the install was cancelled.
      let message: string | null = null
      let installed: string | null = null
      if (job.kind === 'module') {
        if (await api.addModule(job.version!, job.module!, onProgress)) message = `Added the ${job.title} to Voxear ${job.version}`
      } else {
        const install =
          job.kind === 'release' ? await api.install(job.key, job.source ?? null, job.without ?? [], onProgress) : await api.installFile(job.key, onProgress)
        if (install) {
          installed = install.version
          message = `Installed Voxear ${install.version}`
        }
      }
      drop()
      if (message === null) toast('info', `Cancelled installing ${job.label}`)
      else if (installed === null) toast('ok', message)
      else {
        const version = installed
        toast('ok', message, { label: 'New project', run: () => get().openNewProject(version) })
      }
      void get().refresh()
      void get().loadReleases()
    } catch (error) {
      update({ state: 'failed', error: messageOf(error) })
      toast('error', `Couldn't install ${job.label}: ${messageOf(error)}`)
    }
    void runQueue()
  }

  const enqueue = (job: Job) => {
    if (get().jobs.some((existing) => existing.key === job.key && existing.state !== 'failed')) return
    set((state) => ({ jobs: [...state.jobs.filter((j) => j.key !== job.key), job] }))
    void runQueue()
  }

  return {
    view: 'projects',
    info: null,
    installs: [],
    projects: [],
    loaded: false,
    releases: null,
    releasesError: null,
    releasesLoading: false,
    jobs: [],
    newProject: { open: false },
    installSheet: false,
    highlight: null,
    upgrading: null,
    backupsOf: null,

    setView: (view) => {
      toFront()
      set({ view })
    },

    init: () => {
      loading ??= (async () => {
        try {
          set({ info: await api.info() })
        } catch (error) {
          toast('error', messageOf(error))
        }
        await get().refresh()
        set({ loaded: true })
        void get().loadReleases()
      })()
      return loading
    },

    refresh: async () => {
      try {
        const [installs, projects] = await Promise.all([api.listInstalls(), api.listProjects()])
        set({ installs, projects })
      } catch (error) {
        toast('error', messageOf(error))
      }
    },

    loadReleases: async () => {
      set({ releasesLoading: true })
      try {
        set({ releases: await api.listReleases(), releasesError: null })
      } catch (error) {
        set({ releasesError: messageOf(error) })
      } finally {
        set({ releasesLoading: false })
      }
    },

    queueInstall: (version, without = [], source = null) =>
      enqueue({ key: version, label: `Voxear ${version}`, kind: 'release', state: 'queued', progress: null, without, source }),

    queueModule: (version, name, title) =>
      enqueue({
        key: `${version}+${name}`,
        label: `the ${title} for Voxear ${version}`,
        kind: 'module',
        state: 'queued',
        progress: null,
        version,
        module: name,
        title
      }),

    retryJob: (key) => {
      const job = get().jobs.find((j) => j.key === key)
      if (job) enqueue({ ...job, state: 'queued', progress: null, error: undefined })
    },

    queueFile: (path) => {
      const name = path.split(/[\\/]/).pop() ?? path
      enqueue({ key: path, label: name, kind: 'file', state: 'queued', progress: null })
    },

    cancelJob: (key) => {
      const job = get().jobs.find((j) => j.key === key)
      if (job?.state === 'running') void api.cancelInstall(key)
      else set((state) => ({ jobs: state.jobs.filter((j) => j.key !== key) }))
    },

    dismissJob: (key) => set((state) => ({ jobs: state.jobs.filter((j) => j.key !== key) })),

    openNewProject: (version) => {
      toFront()
      set({ newProject: { open: true, version }, installSheet: false })
    },
    closeNewProject: () => set({ newProject: { open: false } }),
    setInstallSheet: (installSheet) => {
      if (installSheet) toFront()
      set({ installSheet })
      if (installSheet && !get().releasesLoading) void get().loadReleases()
    },
    setHighlight: (highlight) => set({ highlight }),
    openUpgrade: (upgrading) => {
      if (upgrading) toFront()
      set({ upgrading })
    },
    openBackups: (backupsOf) => {
      if (backupsOf) toFront()
      set({ backupsOf })
    }
  }
})
