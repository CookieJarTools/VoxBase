import { create } from 'zustand'
import { call, inTauri, listen, messageOf } from '../../lib/backend'
import { confirm, prompt, toast, useShell } from '../../shell/store'
import * as branchops from './git/branchops'
import { cloneRepo } from './git/clone'
import * as conflicts from './git/conflicts'
import { createRepo } from './git/create'
import * as diffs from './git/diff'
import { gitExec, gitVersion } from './git/exec'
import * as github from './git/github'
import * as lfs from './git/lfs'
import { listCommits, listFileCommits } from './git/log'
import * as rebase from './git/rebase'
import * as remote from './git/remote'
import { isRepo, listRefs, openRepo, workingStatus } from './git/repo'
import * as reword from './git/reword'
import * as stage from './git/stage'
import * as stash from './git/stash'
import * as worktree from './git/worktree'
import { sanitizeBranchName } from './lib/branchname'
import type { GitProgressEvent } from './lib/git-progress'
import { computeGraph } from './lib/graph/layout'
import { parseGitCommand } from './lib/parse-cmd'
import type { RebaseStep } from './lib/rebase-todo'
import type {
  Commit,
  Favourites,
  FileDiff,
  FileStatus,
  GithubOwners,
  GithubStatus,
  GraphRow,
  LfsRule,
  LfsStatus,
  MergeState,
  MergeStrategy,
  OpLogEntry,
  Ref,
  RepoCreateOptions,
  RepoInfo,
  RepoRef,
  Settings,
  SettingsStore,
  Stash,
  Workspace,
  WorkingStatus,
  Worktree
} from './types'

export type FavKind = 'repo' | 'branch' | 'commit'

/** The screens of the module. */
export type View = 'history' | 'changes' | 'stashes' | 'rebase' | 'worktrees' | 'lfs' | 'conflicts'

/** What a guided action of Minimal Mode came to, in words for someone who doesn't know git. */
export interface StudioResult {
  ok: boolean
  message: string
  /** True when the situation needs a person (e.g. a merge conflict). */
  needsHuman?: boolean
  /** Offer to install the GitHub CLI. */
  needsGhInstall?: boolean
  /** Offer to sign in to GitHub. */
  needsGhAuth?: boolean
}

/** The module's own dialogs; one is open at a time. */
export type Dialog =
  | { kind: 'merge'; source: string }
  | { kind: 'clone' }
  | { kind: 'newRepo' }
  | { kind: 'worktree' }
  | { kind: 'fileHistory'; file: string; commits: Commit[] }
  | { kind: 'reword'; hash: string; message: string; isHead: boolean }
export type DiffMode = 'split' | 'unified'

export interface SelectedFile {
  file: string
  staged: boolean
  /** When set, the file is being viewed from a historical commit. */
  commitHash?: string
}

interface State {
  /** Null until git has been looked for. */
  gitOk: boolean | null
  gitVersion: string
  /** Why git can't be used, when it can't. */
  gitError: string

  repo: RepoInfo | null
  openRepos: RepoRef[]
  /** Named groups of tabs. `openRepos` is the active one's. */
  workspaces: Workspace[]
  activeWorkspaceId: string
  recent: RepoRef[]
  /** Which file the settings are kept in; CrumbTree's when that program is set up here. */
  settingsStore: SettingsStore | null
  refs: Ref[]
  commits: Commit[]
  rows: GraphRow[]
  status: WorkingStatus | null

  view: View
  selectedHash: string | null
  /** A commit the History view should scroll to (consumed by CommitGraph). */
  pendingScroll: string | null
  /** Bumped to ask the History view to put the cursor in its search field. */
  searchFocus: number
  commitFiles: FileStatus[]
  selectedFile: SelectedFile | null
  diff: FileDiff | null
  diffMode: DiffMode
  diffLoading: boolean

  opLog: OpLogEntry[]
  /** Live progress of the running network op, or null when idle. */
  progress: GitProgressEvent | null
  drawerOpen: boolean
  /** True when *we* opened the log for an op, so we know to put it back after. */
  drawerAutoOpened: boolean
  /** The log is only lifted a crack (the friend peeking), not opened properly. */
  drawerPeek: boolean
  /** The little mascot at the bottom of the module. Purely cosmetic. */
  gitFriend: boolean
  /** Minimal Mode: the plain-language view for people who don't know git. */
  noobMode: boolean
  /** What is running, for the bar: "Fetching…". */
  busy: string | null

  favourites: Favourites
  layout: Record<string, number>
  mergeState: MergeState | null
  stashes: Stash[]
  dialog: Dialog | null

  github: GithubStatus
  githubOwners: GithubOwners | null
  worktrees: Worktree[]
  lfsStatus: LfsStatus | null
  lfsRules: LfsRule[]
  lfsFiles: string[]
  lfsTrackedFiles: string[]
  lfsLoading: boolean

  init(): Promise<void>
  /** Reads the settings again when their file changed on disk, as it does when CrumbTree saves. */
  syncSettings(): Promise<void>
  createWorkspace(): Promise<void>
  switchWorkspace(id: string): Promise<void>
  renameWorkspace(id: string): Promise<void>
  deleteWorkspace(id: string): Promise<void>
  setNoobMode(on: boolean): void
  setGitFriend(on: boolean): void
  peekDrawer(on: boolean): void
  openDialogFor(dialog: Dialog): void
  closeDialog(): void
  /** Asks for a folder. Resolves to null when nothing was picked. */
  pickFolder(title: string): Promise<string | null>
  reveal(path: string): void
  openExternal(url: string): void
  readClipboard(): Promise<string>
  openDialog(): Promise<void>
  openPath(path: string): Promise<void>
  switchRepo(path: string): Promise<void>
  closeRepo(path: string): Promise<void>
  refresh(): Promise<void>
  setView(view: View): void
  selectCommit(hash: string): Promise<void>
  selectWorkingFile(file: string, staged: boolean): Promise<void>
  selectCommitFile(file: string, hash: string): Promise<void>
  setDiffMode(mode: DiffMode): void
  focusSearch(): void

  stage(file: string): Promise<void>
  unstage(file: string): Promise<void>
  stagePatch(patch: string, reverse: boolean): Promise<void>
  discard(file: string): Promise<void>
  stageMany(paths: string[]): Promise<void>
  unstageMany(paths: string[]): Promise<void>
  discardMany(paths: string[]): Promise<void>
  /** Resolves to whether the commit was made. */
  commit(message: string, amend: boolean): Promise<boolean>

  checkout(ref: string): Promise<void>
  fetch(): Promise<void>
  pull(): Promise<void>
  push(): Promise<void>
  pullBranch(branch: string): Promise<void>
  newBranch(startPoint?: string): Promise<void>
  /** Rescues a detached HEAD by putting a branch on it. */
  branchHere(): Promise<void>
  renameBranch(name: string): Promise<void>
  deleteBranch(name: string): Promise<void>
  newTag(ref: string): Promise<void>
  deleteTag(name: string): Promise<void>
  /** Opens the dialog that asks how to merge `source` into the current branch. */
  merge(source: string): void
  mergeInto(source: string, strategy: MergeStrategy): Promise<void>
  resolveConflictFile(file: string, content: string): Promise<void>
  useConflictSide(file: string, side: 'ours' | 'theirs'): Promise<void>
  continueMerge(): Promise<void>
  abortMerge(): Promise<void>
  revert(hash: string): Promise<void>
  /** Opens the dialog for changing a commit's message. */
  rewordCommit(hash: string): Promise<void>
  applyReword(hash: string, message: string): Promise<void>
  openFileHistory(file: string): Promise<void>
  /** Resolves to whether the rebase ran to its end or paused as asked. */
  runRebase(base: string | null, steps: RebaseStep[]): Promise<boolean>

  loadWorktrees(): Promise<void>
  addWorktree(dir: string, branch: string, create: boolean, base?: string): Promise<boolean>
  removeWorktree(path: string): Promise<void>
  pruneWorktrees(): Promise<void>
  lockWorktree(path: string, locked: boolean): Promise<void>

  loadLfs(): Promise<void>
  lfsSetup(): Promise<void>
  trackLfs(pattern: string): Promise<void>
  untrackLfs(pattern: string): Promise<void>

  githubStatus(): Promise<void>
  installGithubCli(): Promise<boolean>
  githubSignIn(): void
  loadOwners(): Promise<void>
  createPrFor(branch: string): Promise<void>
  createRepo(options: RepoCreateOptions): Promise<boolean>
  cloneRepo(url: string, dir: string, name: string): Promise<boolean>

  studioPull(): Promise<StudioResult>
  studioNewBranch(name: string, from: string): Promise<StudioResult>
  studioSave(message: string): Promise<StudioResult>
  studioFinish(): Promise<StudioResult>
  /** Fetches quietly, so the count of changes to get stays true. */
  pollUpdates(): Promise<void>

  /** Asks for a note, then stashes the working tree, or only `paths` when given. Resolves to whether it did. */
  stashChanges(paths?: string[]): Promise<boolean>
  applyStash(ref: string): Promise<void>
  popStash(ref: string): Promise<void>
  dropStash(ref: string): Promise<void>

  toggleDrawer(open?: boolean): void
  runTerminal(command: string): Promise<void>
  copy(text: string, label?: string): Promise<void>
  toggleFav(kind: FavKind, id: string): void
  isFav(kind: FavKind, id: string): boolean
  setSize(key: string, px: number): void
  focusCommit(hash: string): void
  consumeScroll(): void
}

const DIFF_MODE_KEY = 'voxbase.git.diffMode'
const COMMIT_LIMIT = 2000

let starting: Promise<void> | null = null
let typedId = -1
let layoutTimer: ReturnType<typeof setTimeout> | null = null

let warnedBroken = false

/** Remembers which file the settings went to, and says so once when CrumbTree's can't be used. */
function noteStore(store: SettingsStore) {
  useGit.setState({ settingsStore: store })
  if (store.broken && !warnedBroken) {
    warnedBroken = true
    toast('error', `CrumbTree's settings file (${store.broken}) can't be read, so it is left alone and Git keeps its own settings for now.`)
  }
}

function saveSettings(patch: Partial<Settings>) {
  call<SettingsStore>('git.settingsSet', { patch })
    .then(noteStore)
    .catch(() => {})
}

const DEFAULT_WORKSPACE = 'default'

/** The settings as the store holds them. A file from an older version, or edited by hand, may lack keys. */
function fromSettings(settings: Partial<Settings>) {
  const saved: Partial<Favourites> = settings.favourites ?? {}
  const workspaces = settings.workspaces?.length
    ? settings.workspaces
    : [{ id: DEFAULT_WORKSPACE, name: 'Default', repos: settings.openRepos ?? [], activeRepo: settings.activeRepo ?? null }]
  const active = workspaces.find((workspace) => workspace.id === settings.activeWorkspaceId) ?? workspaces[0]
  return {
    workspaces,
    active,
    recent: settings.recentRepos ?? [],
    favourites: { repos: saved.repos ?? [], branches: saved.branches ?? {}, commits: saved.commits ?? {} },
    layout: settings.layout ?? {},
    noobMode: settings.noobMode ?? false,
    gitFriend: settings.gitFriend ?? true
  }
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

function fail(error: unknown) {
  toast('error', messageOf(error))
}

function toggleIn(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id]
}

const NO_REPO = {
  repo: null,
  refs: [],
  commits: [],
  rows: [],
  status: null,
  selectedHash: null,
  selectedFile: null,
  diff: null,
  commitFiles: [],
  stashes: [],
  mergeState: null,
  worktrees: [],
  lfsStatus: null,
  lfsRules: [],
  lfsFiles: [],
  lfsTrackedFiles: [],
  dialog: null
}

export const useGit = create<State>((set, get) => {
  /** The open repository's path, for an action that needs one. */
  const here = () => get().repo?.path ?? null

  /** Folds the tabs into the active workspace and saves every workspace. */
  const persistRepos = () => {
    const { openRepos, activeWorkspaceId } = get()
    const activeRepo = here()
    const workspaces = get().workspaces.map((workspace) => (workspace.id === activeWorkspaceId ? { ...workspace, repos: openRepos, activeRepo } : workspace))
    set({ workspaces })
    // The two older keys are kept in step, for a CrumbTree from before workspaces.
    saveSettings({ workspaces, activeWorkspaceId, openRepos, activeRepo })
  }

  /** Shows the repository a workspace was last on, or nothing when it is gone. */
  const reopen = async (target: string | null) => {
    if (!target) return
    // Reopen quietly: a repository that has been moved or deleted since just drops out of the tabs.
    try {
      if (!(await isRepo(target))) throw new Error('gone')
      await show(await openRepo(target))
    } catch {
      set({ openRepos: get().openRepos.filter((repo) => repo.path !== target) })
      persistRepos()
    }
  }

  /** What GitHub needs before a pull request can be opened, in words, or null when it is ready. */
  const githubMissing = async (): Promise<GithubStatus['reason'] | null> => {
    await get().githubStatus()
    const status = get().github
    return status.connected ? null : (status.reason ?? 'not-authed')
  }

  /** Shows the working file's diff again after the index or the tree changed under it. */
  const reloadDiff = async () => {
    const selected = get().selectedFile
    if (selected && !selected.commitHash) await get().selectWorkingFile(selected.file, selected.staged)
  }

  /** Runs something that changes the repository, then shows the result. Resolves to whether it worked. */
  const act = async (work: (path: string) => Promise<unknown>, done?: string): Promise<boolean> => {
    const path = here()
    if (!path) return false
    try {
      await work(path)
      if (done) toast('ok', done)
      await get().refresh()
      return true
    } catch (error) {
      fail(error)
      return false
    }
  }

  /** The same, for the index: the diff on screen has to follow. */
  const actOnIndex = async (work: (path: string) => Promise<unknown>) => {
    if (await act(work)) await reloadDiff()
  }

  /** A network operation: the bar says what is running and the log opens itself while there is progress. */
  const sync = async (busy: string, work: (path: string) => Promise<unknown>, done: string) => {
    const path = here()
    if (!path || get().busy) return
    const wasOpen = get().drawerOpen
    set({ busy })
    try {
      await work(path)
      toast('ok', done)
      await get().refresh()
      // Put the log back the way we found it. After a failure it stays: the error is why you'd want it.
      if (!wasOpen && get().drawerAutoOpened) set({ drawerOpen: false })
    } catch (error) {
      fail(error)
    } finally {
      set({ busy: null, progress: null, drawerAutoOpened: false })
    }
  }

  const withStash = async (work: (path: string) => Promise<unknown>) => {
    const path = here()
    if (!path) return
    set({ busy: 'Stashing…' })
    try {
      await work(path)
    } catch (error) {
      fail(error)
    } finally {
      set({ busy: null })
    }
    await get().refresh()
    await reloadDiff()
  }

  const show = async (repo: RepoInfo) => {
    set({ ...NO_REPO, repo, view: 'history' })
    persistRepos()
    await get().refresh()
  }

  const start = async () => {
    listen<OpLogEntry>('git-oplog', (entry) => set((s) => ({ opLog: [...s.opLog.slice(-499), entry] })))
    // The first update is also the cue to show the log: without progress there is nothing to watch.
    listen<GitProgressEvent | null>('git-progress', (progress) => {
      // A real operation takes the log over properly, even if the friend was mid-peek.
      if (progress && (!get().drawerOpen || get().drawerPeek)) set({ drawerOpen: true, drawerAutoOpened: true, drawerPeek: false })
      set({ progress })
    })

    let target: string | null = null
    try {
      const loaded = await call<{ settings: Partial<Settings>; store: SettingsStore }>('git.settingsGet')
      const { active, ...settings } = fromSettings(loaded.settings)
      set({ ...settings, activeWorkspaceId: active.id, openRepos: active.repos })
      target = active.activeRepo ?? active.repos[0]?.path ?? null
      noteStore(loaded.store)
    } catch {
      // The defaults will do.
    }
    try {
      set({ gitOk: true, gitVersion: await gitVersion() })
    } catch (error) {
      set({ gitOk: false, gitError: messageOf(error) })
      return
    }
    call<OpLogEntry[]>('git.oplog')
      .then((opLog) => {
        // Commands that ran while the list was on its way are in it and have also arrived as events.
        const known = new Set(opLog.map((entry) => entry.id))
        set((s) => ({ opLog: [...opLog, ...s.opLog.filter((entry) => !known.has(entry.id))] }))
      })
      .catch(() => {})

    void get().githubStatus()
    await reopen(target)
  }

  return {
    gitOk: null,
    gitVersion: '',
    gitError: '',
    ...NO_REPO,
    openRepos: [],
    workspaces: [{ id: DEFAULT_WORKSPACE, name: 'Default', repos: [], activeRepo: null }],
    activeWorkspaceId: DEFAULT_WORKSPACE,
    recent: [],
    settingsStore: null,
    drawerPeek: false,
    gitFriend: true,
    noobMode: false,
    dialog: null,
    github: { connected: false, login: null },
    githubOwners: null,
    worktrees: [],
    lfsStatus: null,
    lfsRules: [],
    lfsFiles: [],
    lfsTrackedFiles: [],
    lfsLoading: false,
    view: 'history',
    pendingScroll: null,
    searchFocus: 0,
    diffMode: localStorage.getItem(DIFF_MODE_KEY) === 'unified' ? 'unified' : 'split',
    diffLoading: false,
    opLog: [],
    progress: null,
    drawerOpen: false,
    drawerAutoOpened: false,
    busy: null,
    favourites: { repos: [], branches: {}, commits: {} },
    layout: {},

    // Asked for by the view when it mounts and by the palette before it acts: the work happens once.
    init: () => (starting ??= start()),

    syncSettings: async () => {
      const known = get().settingsStore
      if (!known) return
      try {
        const now = await call<SettingsStore>('git.settingsInfo')
        if (now.path === known.path && now.stamp === known.stamp && now.broken === known.broken) return
        const loaded = await call<{ settings: Partial<Settings>; store: SettingsStore }>('git.settingsGet')
        const { active, ...settings } = fromSettings(loaded.settings)
        // The tabs follow the file, but the repository on screen stays: it only gains a tab if it lost its own.
        const mine = settings.workspaces.find((workspace) => workspace.id === get().activeWorkspaceId) ?? active
        const repo = get().repo
        const openRepos = !repo || mine.repos.some((tab) => tab.path === repo.path) ? mine.repos : [...mine.repos, { path: repo.path, name: repo.name }]
        set({ ...settings, activeWorkspaceId: mine.id, openRepos })
        noteStore(loaded.store)
      } catch {
        // Whatever was loaded before stays.
      }
    },

    createWorkspace: async () => {
      const typed = await prompt({ title: 'New workspace', label: 'A workspace is a named group of repository tabs', placeholder: 'Client work', confirm: 'Create workspace' })
      if (typed === null) return
      persistRepos()
      const id = `ws-${Date.now().toString(36)}-${Math.round(Math.random() * 1e6).toString(36)}`
      const workspace: Workspace = { id, name: typed.trim() || 'Workspace', repos: [], activeRepo: null }
      set({ ...NO_REPO, workspaces: [...get().workspaces, workspace], activeWorkspaceId: id, openRepos: [] })
      saveSettings({ workspaces: get().workspaces, activeWorkspaceId: id })
      toast('ok', `Workspace ${workspace.name} created`)
    },

    switchWorkspace: async (id) => {
      if (id === get().activeWorkspaceId) return
      persistRepos()
      const target = get().workspaces.find((workspace) => workspace.id === id)
      if (!target) return
      set({ ...NO_REPO, activeWorkspaceId: id, openRepos: target.repos })
      saveSettings({ activeWorkspaceId: id })
      await reopen(target.activeRepo ?? target.repos[0]?.path ?? null)
    },

    renameWorkspace: async (id) => {
      const current = get().workspaces.find((workspace) => workspace.id === id)
      if (!current) return
      const typed = await prompt({ title: 'Rename workspace', label: `New name for ${current.name}`, value: current.name, confirm: 'Rename' })
      const name = typed?.trim()
      if (!name) return
      const workspaces = get().workspaces.map((workspace) => (workspace.id === id ? { ...workspace, name } : workspace))
      set({ workspaces })
      saveSettings({ workspaces })
    },

    deleteWorkspace: async (id) => {
      const all = get().workspaces
      const workspace = all.find((item) => item.id === id)
      if (!workspace) return
      if (all.length < 2) return toast('info', 'You need at least one workspace.')
      const ok = await confirm({
        title: `Delete workspace ${workspace.name}?`,
        message: `Its ${plural(workspace.repos.length, 'tab')} ${workspace.repos.length === 1 ? 'is' : 'are'} closed. The repositories themselves stay on disk.`,
        confirm: 'Delete workspace',
        danger: true
      })
      if (!ok) return
      const workspaces = all.filter((item) => item.id !== id)
      if (get().activeWorkspaceId !== id) {
        set({ workspaces })
        return saveSettings({ workspaces })
      }
      const next = workspaces[0]
      set({ ...NO_REPO, workspaces, activeWorkspaceId: next.id, openRepos: next.repos })
      saveSettings({ workspaces, activeWorkspaceId: next.id })
      await reopen(next.activeRepo ?? next.repos[0]?.path ?? null)
    },

    setNoobMode: (noobMode) => {
      set({ noobMode })
      saveSettings({ noobMode })
    },

    setGitFriend: (gitFriend) => {
      set({ gitFriend })
      saveSettings({ gitFriend })
      toast('info', gitFriend ? 'Your git friend is back.' : 'Your git friend has gone for a nap.')
    },

    // The friend lifting the log a crack. Kept apart from toggleDrawer so a real open is never taken for a peek.
    peekDrawer: (on) => set({ drawerOpen: on, drawerPeek: on }),

    openDialogFor: (dialog) => set({ dialog }),
    closeDialog: () => set({ dialog: null }),

    pickFolder: async (title) => {
      try {
        if (inTauri) {
          const { open } = await import('@tauri-apps/plugin-dialog')
          const picked = await open({ directory: true, title })
          return typeof picked === 'string' ? picked : null
        }
        return await prompt({ title, label: 'Folder', confirm: 'Choose', placeholder: '/path/to/folder' })
      } catch (error) {
        fail(error)
        return null
      }
    },

    reveal: (path) => {
      if (!inTauri) return void get().copy(path, 'path')
      void import('@tauri-apps/plugin-opener').then(({ revealItemInDir }) => revealItemInDir(path)).catch(fail)
    },

    openExternal: (url) => {
      if (!inTauri) return void window.open(url, '_blank', 'noopener')
      void import('@tauri-apps/plugin-opener').then(({ openUrl }) => openUrl(url)).catch(fail)
    },

    readClipboard: async () => {
      try {
        return await navigator.clipboard.readText()
      } catch {
        return ''
      }
    },
    openDialog: async () => {
      const path = await get().pickFolder('Open a repository')
      if (path) await get().openPath(path)
    },

    openPath: async (path) => {
      set({ busy: 'Opening…' })
      try {
        if (!(await isRepo(path))) throw new Error(`${path} isn't a git repository.`)
        const repo = await openRepo(path)
        const tab = { path: repo.path, name: repo.name }
        // A folder inside an open repository resolves to that repository: keep one tab for it.
        const openRepos = get().openRepos.some((open) => open.path === repo.path) ? get().openRepos : [...get().openRepos, tab]
        set({ openRepos })
        call<{ recent: RepoRef[]; store: SettingsStore }>('git.addRecent', tab)
          .then(({ recent, store }) => {
            set({ recent })
            noteStore(store)
          })
          .catch(() => {})
        await show(repo)
      } catch (error) {
        fail(error)
      } finally {
        set({ busy: null })
      }
    },

    switchRepo: async (path) => {
      if (here() === path) return
      set({ busy: 'Opening…' })
      try {
        await show(await openRepo(path))
      } catch (error) {
        fail(error)
      } finally {
        set({ busy: null })
      }
    },

    closeRepo: async (path) => {
      const openRepos = get().openRepos.filter((repo) => repo.path !== path)
      const wasActive = here() === path
      set({ openRepos })
      if (wasActive) {
        set(NO_REPO)
        if (openRepos.length > 0) return get().switchRepo(openRepos[openRepos.length - 1].path)
      }
      persistRepos()
    },

    refresh: async () => {
      const path = here()
      if (!path) return
      try {
        const [refs, commits, status, merge, stashes] = await Promise.all([
          listRefs(path),
          listCommits(path, COMMIT_LIMIT),
          workingStatus(path),
          conflicts.mergeState(path),
          stash.listStashes(path)
        ])
        const repo = await openRepo(path)
        // Another repository may have been opened while this one was being read.
        if (here() !== path) return
        set({ refs, commits, rows: computeGraph(commits), status, repo, mergeState: merge.inProgress ? merge : null, stashes })
      } catch (error) {
        fail(error)
      }
    },

    setView: (view) => set({ view }),

    selectCommit: async (hash) => {
      const path = here()
      if (!path) return
      set({ selectedHash: hash, selectedFile: null, diff: null })
      try {
        const commitFiles = await diffs.commitFiles(path, hash)
        if (get().selectedHash === hash) set({ commitFiles })
      } catch (error) {
        fail(error)
      }
    },

    selectWorkingFile: async (file, staged) => {
      const path = here()
      if (!path) return
      // Reloading the file already on screen keeps the old diff up until the new one is in: no flicker.
      const same = get().selectedFile?.file === file && get().selectedFile?.staged === staged && !get().selectedFile?.commitHash
      set({ selectedFile: { file, staged }, diffLoading: !same, diff: same ? get().diff : null })
      try {
        const diff = await diffs.fileDiff(path, file, staged)
        if (get().selectedFile?.file === file && get().selectedFile?.staged === staged) set({ diff, diffLoading: false })
      } catch (error) {
        set({ diffLoading: false })
        fail(error)
      }
    },

    selectCommitFile: async (file, hash) => {
      const path = here()
      if (!path) return
      set({ selectedFile: { file, staged: false, commitHash: hash }, diffLoading: true, diff: null })
      try {
        const diff = await diffs.commitFileDiff(path, hash, file)
        if (get().selectedFile?.file === file && get().selectedFile?.commitHash === hash) set({ diff, diffLoading: false })
      } catch (error) {
        set({ diffLoading: false })
        fail(error)
      }
    },

    setDiffMode: (diffMode) => {
      localStorage.setItem(DIFF_MODE_KEY, diffMode)
      set({ diffMode })
    },

    focusSearch: () => set((s) => ({ view: 'history', searchFocus: s.searchFocus + 1 })),

    stage: (file) => actOnIndex((path) => stage.stageFile(path, file)),
    unstage: (file) => actOnIndex((path) => stage.unstageFile(path, file)),
    discard: (file) => actOnIndex((path) => stage.discardFile(path, file)),

    // Bulk variants: ONE git command + ONE refresh. Never loop the single-file ops —
    // git holds one index.lock, so parallel adds collide, and per-file refreshes storm.
    stageMany: async (paths) => {
      if (paths.length > 0) await actOnIndex((path) => stage.stagePaths(path, paths))
    },
    unstageMany: async (paths) => {
      if (paths.length > 0) await actOnIndex((path) => stage.unstagePaths(path, paths))
    },
    discardMany: async (paths) => {
      if (paths.length > 0) await actOnIndex((path) => stage.discardPaths(path, paths))
    },
    stagePatch: (patch, reverse) => actOnIndex((path) => stage.applyPatch(path, patch, reverse)),

    commit: async (message, amend) => {
      const repo = get().repo
      if (!repo) return false
      // Committing on a detached HEAD strands the commit on no branch: it can't be
      // pushed and git will eventually garbage-collect it. Put it on a branch first
      // so "commit then push" works the way you'd expect.
      if (repo.head.detached && !amend) {
        const typed = await prompt({
          title: "You're not on a branch",
          label: "This commit wouldn't belong to any branch and couldn't be pushed. Name a branch to commit on",
          placeholder: 'my-branch',
          confirm: 'Create branch and commit'
        })
        const name = typed && sanitizeBranchName(typed)
        if (!name) return false
        try {
          await branchops.createBranch(repo.path, name)
        } catch (error) {
          fail(error)
          return false
        }
      }
      const done = await act((path) => stage.createCommit(path, message, amend), amend ? 'Commit amended' : 'Commit created')
      if (done) set({ selectedFile: null, diff: null })
      return done
    },

    checkout: async (ref) => {
      const path = here()
      if (!path) return
      try {
        await remote.checkout(path, ref)
        toast('ok', `Checked out ${ref}`)
        await get().refresh()
      } catch (error) {
        const message = messageOf(error)
        // A dirty working tree blocks the switch. Rather than dumping git's raw
        // "your local changes would be overwritten / could not detach HEAD", offer
        // to stash the changes aside and switch (they can restore from Stashes).
        if (!/overwritten by checkout|could not detach|Please commit your changes/i.test(message)) return fail(error)
        const ok = await confirm({
          title: `Stash your changes and switch to ${ref}?`,
          message: `Switching to ${ref} would overwrite changes you haven't committed. They can be stashed first; bring them back any time from Stashes.`,
          confirm: 'Stash and switch'
        })
        if (!ok) return
        await act(async () => {
          await stash.createStash(path, `Before switching to ${ref}`, true)
          await remote.checkout(path, ref)
        }, `Checked out ${ref}. Your changes are stashed.`)
      }
    },

    fetch: () => sync('Fetching…', (path) => remote.fetchAll(path), 'Fetched'),
    pull: () => sync('Pulling…', (path) => remote.pull(path), 'Pulled'),
    push: () => {
      const head = get().repo?.head
      // The first push of a branch also tells git where it goes from now on.
      if (head?.branch && !head.upstream) {
        const branch = head.branch
        return sync('Pushing…', (path) => remote.pushBranch(path, branch), `Pushed ${branch} to origin`)
      }
      return sync('Pushing…', (path) => remote.push(path), 'Pushed')
    },

    // Fast-forward a branch from its upstream without checking it out.
    pullBranch: async (branch) => {
      const repo = get().repo
      if (!repo) return
      // Can't refspec-fetch into the checked-out branch — that's a normal pull.
      if (branch === repo.head.branch) return get().pull()
      const wasOpen = get().drawerOpen
      set({ busy: `Updating ${branch}…` })
      try {
        const result = await remote.pullBranch(repo.path, branch)
        await get().refresh()
        if (!wasOpen && get().drawerAutoOpened) set({ drawerOpen: false })
        if (result.updated > 0) {
          toast('ok', `Updated ${branch}: ${result.updated} new commit${result.updated === 1 ? '' : 's'} from ${result.upstream}.`)
        } else {
          toast('info', `${branch} is already up to date with ${result.upstream}.`)
        }
      } catch (error) {
        fail(error)
      } finally {
        set({ busy: null, progress: null, drawerAutoOpened: false })
      }
    },

    newBranch: async (startPoint) => {
      const typed = await prompt({
        title: 'New branch',
        label: startPoint ? `Create a branch at ${startPoint} and switch to it` : 'Create a branch here and switch to it',
        placeholder: 'branch-name',
        confirm: 'Create branch'
      })
      const name = typed && sanitizeBranchName(typed)
      if (name) await act((path) => branchops.createBranch(path, name, startPoint), `Created branch ${name}`)
    },

    branchHere: async () => {
      const head = get().repo?.head
      if (!head) return
      const typed = await prompt({
        title: 'Create a branch here',
        label: `Puts a branch at ${head.hash ?? 'HEAD'} and switches to it, so commits made here are kept`,
        placeholder: 'my-branch',
        confirm: 'Create branch'
      })
      const name = typed && sanitizeBranchName(typed)
      if (name) await act((path) => branchops.createBranch(path, name), `You're now on ${name}`)
    },

    renameBranch: async (name) => {
      const typed = await prompt({ title: 'Rename branch', label: `New name for ${name}`, value: name, confirm: 'Rename' })
      const next = typed && sanitizeBranchName(typed)
      if (next && next !== name) await act((path) => branchops.branchRename(path, name, next), `Renamed to ${next}`)
    },

    deleteBranch: async (name) => {
      const path = here()
      if (!path) return
      const ok = await confirm({
        title: `Delete branch ${name}?`,
        message: 'This removes only your local branch. A copy on a remote stays where it is.',
        confirm: 'Delete branch',
        danger: true
      })
      if (!ok) return
      try {
        await branchops.branchDelete(path, name, false)
      } catch (error) {
        if (!/not fully merged/i.test(messageOf(error))) return fail(error)
        const force = await confirm({
          title: `${name} isn't merged`,
          message: `${name} has commits that aren't merged anywhere. Deleting it loses them.`,
          confirm: 'Delete anyway',
          danger: true
        })
        if (!force) return
        try {
          await branchops.branchDelete(path, name, true)
        } catch (second) {
          return fail(second)
        }
      }
      toast('ok', `Deleted branch ${name}`)
      await get().refresh()
    },

    newTag: async (ref) => {
      const name = await prompt({ title: 'New tag', label: `Tag ${ref}`, placeholder: 'v1.0.0', confirm: 'Create tag' })
      if (name) await act((path) => branchops.tagCreate(path, name, ref), `Created tag ${name}`)
    },

    deleteTag: async (name) => {
      const ok = await confirm({
        title: `Delete tag ${name}?`,
        message: 'This removes the tag from this repository only.',
        confirm: 'Delete tag',
        danger: true
      })
      if (ok) await act((path) => branchops.tagDelete(path, name), `Deleted tag ${name}`)
    },

    merge: (source) => {
      if (get().repo?.head.branch) set({ dialog: { kind: 'merge', source } })
      else toast('info', 'Check out a branch first: there is nothing to merge into while HEAD is detached.')
    },

    mergeInto: async (source, strategy) => {
      const repo = get().repo
      const branch = repo?.head.branch
      if (!repo || !branch) return
      set({ dialog: null })
      // A rebase replaces this branch's own commits; the ones a remote already has would be left behind there.
      if (strategy === 'rebase') {
        const pushed = await rebase.pushedIn(repo.path, `${source}..HEAD`)
        if (pushed > 0) {
          const ok = await confirm({
            title: `Rebase ${branch} onto ${source}?`,
            message: `${plural(pushed, 'commit')} of ${branch} ${pushed === 1 ? 'is' : 'are'} already on a remote. Rebasing replaces ${pushed === 1 ? 'it' : 'them'} with new commits, so the remote's copies no longer match and the next push would have to be forced.`,
            confirm: 'Rebase anyway',
            danger: true
          })
          if (!ok) return
        }
      }
      set({ busy: strategy === 'rebase' ? 'Rebasing…' : 'Merging…' })
      try {
        let outcome
        try {
          outcome = await branchops.mergeCurrent(repo.path, source, strategy)
        } catch (error) {
          // Git refuses to START a merge when uncommitted changes would be clobbered.
          // Offer to stash them and merge; real conflicts are then left in progress.
          if (!/overwritten by merge|Please commit your changes or stash them|cannot rebase: you have unstaged changes/i.test(messageOf(error))) throw error
          set({ busy: null })
          const stashFirst = await confirm({
            title: 'Stash your changes and merge?',
            message: "The merge can't start: you have uncommitted changes to files it needs to update. They can be stashed first; bring them back afterwards from Stashes.",
            confirm: 'Stash and merge'
          })
          if (!stashFirst) return
          set({ busy: 'Stashing, then merging…' })
          await stash.createStash(repo.path, `Before merging ${source}`, true)
          outcome = await branchops.mergeCurrent(repo.path, source, strategy)
        }
        await get().refresh()
        if (outcome.conflict) {
          set({ view: 'conflicts' })
          toast('info', `Merging ${source} hit conflicts. Resolve them here or in your editor, then continue.`)
        } else if (outcome.upToDate && outcome.behindUpstream) {
          const behind = outcome.behindUpstream
          toast('info', `Nothing to merge: ${source} is already in ${branch}, and your ${source} is ${behind.count} behind ${behind.ref}. Pull ${source} to get the newer changes.`)
        } else if (outcome.upToDate) {
          toast('info', `Nothing to merge: ${source} is already in ${branch}.`)
        } else {
          toast('ok', strategy === 'rebase' ? `Rebased ${branch} onto ${source}` : `Merged ${source} into ${branch}`)
        }
      } catch (error) {
        fail(error)
      } finally {
        set({ busy: null })
      }
    },

    resolveConflictFile: async (file, content) => {
      await act((path) => conflicts.writeResolved(path, file, content))
    },

    useConflictSide: async (file, side) => {
      await act((path) => conflicts.resolveSide(path, file, side))
    },

    continueMerge: async () => {
      const path = here()
      if (!path) return
      set({ busy: 'Finishing…' })
      try {
        // Re-read state first — conflicts may have been resolved in an external editor.
        // Only files that were staged there count as resolved.
        const current = await conflicts.mergeState(path)
        const left = current.conflicted.length
        if (left > 0) {
          set({ mergeState: current.inProgress ? current : null, view: 'conflicts' })
          toast('error', `${left} file${left === 1 ? ' still has' : 's still have'} conflicts. Resolve ${left === 1 ? 'it' : 'them'} here, or in your editor and stage ${left === 1 ? 'it' : 'them'}, then continue.`)
          return
        }
        const after = await conflicts.mergeContinue(path)
        await get().refresh()
        if (after.inProgress) {
          if (after.conflicted.length > 0) set({ view: 'conflicts' })
          toast('info', after.conflicted.length > 0 ? 'More conflicts to resolve.' : 'The rebase paused at the next commit to edit.')
        } else {
          if (get().view === 'conflicts') set({ view: 'history' })
          toast('ok', current.kind === 'rebase' ? 'Rebase complete' : 'Merge complete')
        }
      } catch (error) {
        fail(error)
      } finally {
        set({ busy: null })
      }
    },

    abortMerge: async () => {
      const verb = get().mergeState?.kind === 'rebase' ? 'rebase' : 'merge'
      const ok = await confirm({
        title: `Abort this ${verb}?`,
        message: 'Any conflicts you have resolved so far are undone. Your branches are left as they were.',
        confirm: `Abort ${verb}`,
        danger: true
      })
      if (!ok) return
      if ((await act((path) => conflicts.mergeAbort(path), `The ${verb} was aborted`)) && get().view === 'conflicts') set({ view: 'history' })
    },

    revert: async (hash) => {
      await act((path) => branchops.revertCommit(path, hash), 'Reverted commit')
    },

    rewordCommit: async (hash) => {
      const repo = get().repo
      if (!repo) return
      // An unreadable message just starts the editor empty.
      const message = await reword.commitMessage(repo.path, hash).catch(() => '')
      set({ dialog: { kind: 'reword', hash, message, isHead: hash === 'HEAD' || (repo.head.hash !== null && hash.startsWith(repo.head.hash)) } })
    },

    applyReword: async (hash, message) => {
      const path = here()
      if (!path) return
      const pushed = await rebase.pushedSince(path, hash)
      if (pushed > 0) {
        const ok = await confirm({
          title: 'Reword a commit that is already pushed?',
          message: `This commit and the ones after it (${plural(pushed, 'commit')}) are on a remote. Rewording replaces them with new commits, so the remote's copies no longer match and the next push would have to be forced.`,
          confirm: 'Reword anyway',
          danger: true
        })
        if (!ok) return
      }
      set({ dialog: null, busy: 'Rewording…' })
      try {
        await reword.rewordCommit(path, hash, message)
        toast('ok', 'Commit message updated')
        await get().refresh()
      } catch (error) {
        fail(error)
      } finally {
        set({ busy: null })
      }
    },

    openFileHistory: async (file) => {
      const path = here()
      if (!path) return
      try {
        set({ dialog: { kind: 'fileHistory', file, commits: await listFileCommits(path, file) } })
      } catch (error) {
        fail(error)
      }
    },

    runRebase: async (base, steps) => {
      const path = here()
      if (!path) return false
      set({ busy: 'Rebasing…' })
      try {
        const outcome = await rebase.runInteractiveRebase(path, base, steps)
        await get().refresh()
        if (outcome.conflict) {
          toast('info', 'The rebase hit a conflict. Resolve it to carry on.')
          set({ view: 'conflicts' })
          return false
        }
        // An `edit` step pauses the rebase for the commit to be amended; the strip offers to continue.
        if (get().mergeState?.inProgress) {
          set({ view: 'changes' })
          toast('info', 'The rebase paused so you can edit this commit. Amend it, then continue.')
          return true
        }
        toast('ok', 'Rebase complete')
        set({ view: 'history' })
        return true
      } catch (error) {
        fail(error)
        return false
      } finally {
        set({ busy: null })
      }
    },

    loadWorktrees: async () => {
      const path = here()
      if (!path) return set({ worktrees: [] })
      try {
        const worktrees = await worktree.listWorktrees(path)
        if (here() === path) set({ worktrees })
      } catch (error) {
        fail(error)
      }
    },

    addWorktree: async (dir, branch, create, base) => {
      const path = here()
      if (!path) return false
      set({ busy: 'Creating worktree…' })
      try {
        await worktree.addWorktree(path, { path: dir, branch, create, base })
        toast('ok', `Worktree for ${branch} created`)
        await get().loadWorktrees()
        // A new branch made for the worktree belongs in the sidebar too.
        if (create) await get().refresh()
        return true
      } catch (error) {
        fail(error)
        return false
      } finally {
        set({ busy: null })
      }
    },

    removeWorktree: async (target) => {
      const path = here()
      if (!path) return
      try {
        const changed = await worktree.worktreeChanges(target)
        if (changed.length > 0) {
          const shown = changed.slice(0, 5).join(', ')
          const ok = await confirm({
            title: 'Remove a worktree with uncommitted changes?',
            message: `${target} has ${plural(changed.length, 'file')} with changes that aren't committed (${shown}${changed.length > 5 ? ', …' : ''}). Removing the worktree deletes the folder and those changes with it. Its branch and commits stay.`,
            confirm: 'Remove and lose the changes',
            danger: true
          })
          if (!ok) return
        }
        await worktree.removeWorktree(path, target, changed.length > 0)
        toast('info', 'Worktree removed')
        await get().loadWorktrees()
      } catch (error) {
        fail(error)
      }
    },

    pruneWorktrees: async () => {
      const path = here()
      if (!path) return
      try {
        await worktree.pruneWorktrees(path)
        toast('info', 'Pruned the records of worktrees whose folders are gone')
        await get().loadWorktrees()
      } catch (error) {
        fail(error)
      }
    },

    lockWorktree: async (target, locked) => {
      const path = here()
      if (!path) return
      try {
        if (locked) {
          const reason = await prompt({ title: 'Lock worktree', label: 'Why it is locked (optional)', placeholder: 'On a removable drive', confirm: 'Lock', allowEmpty: true })
          if (reason === null) return
          await worktree.lockWorktree(path, target, reason)
        } else {
          await worktree.unlockWorktree(path, target)
        }
        await get().loadWorktrees()
      } catch (error) {
        fail(error)
      }
    },

    loadLfs: async () => {
      const path = here()
      if (!path) return
      set({ lfsLoading: true })
      try {
        const lfsStatus = await lfs.lfsStatus(path)
        if (here() !== path) return
        set({ lfsStatus })
        if (!lfsStatus.installed) return
        const [lfsRules, lfsFiles, lfsTrackedFiles] = await Promise.all([lfs.listLfsRules(path), lfs.listRepoFiles(path), lfs.lfsTrackedFiles(path)])
        if (here() === path) set({ lfsRules, lfsFiles, lfsTrackedFiles })
      } catch (error) {
        fail(error)
      } finally {
        set({ lfsLoading: false })
      }
    },

    lfsSetup: async () => {
      const path = here()
      if (!path) return
      try {
        await lfs.lfsInstall(path)
        toast('ok', 'Git LFS is set up for this repository')
        await get().loadLfs()
      } catch (error) {
        fail(error)
      }
    },

    trackLfs: async (pattern) => {
      const path = here()
      if (!path) return
      try {
        await lfs.trackPattern(path, pattern)
        toast('ok', `Now tracking ${pattern} in LFS`)
        await get().loadLfs()
        await get().refresh()
      } catch (error) {
        fail(error)
      }
    },

    untrackLfs: async (pattern) => {
      const path = here()
      if (!path) return
      try {
        await lfs.untrackPattern(path, pattern)
        toast('ok', `Stopped tracking ${pattern}`)
        await get().loadLfs()
        await get().refresh()
      } catch (error) {
        fail(error)
      }
    },

    githubStatus: async () => {
      try {
        const status = await github.ghStatus()
        set({ github: status, githubOwners: status.connected ? get().githubOwners : null })
      } catch {
        set({ github: { connected: false, login: null } })
      }
    },

    installGithubCli: async () => {
      toast('info', 'Installing the GitHub CLI. This can take a minute.')
      try {
        await github.ghInstall()
        await get().githubStatus()
        toast('ok', 'The GitHub CLI is installed. Sign in next to finish.')
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },

    githubSignIn: () => {
      github
        .ghAuthLogin()
        .then(() => toast('info', 'A terminal opened for signing in. Finish there, then re-check.'))
        .catch(fail)
    },

    loadOwners: async () => {
      if (!get().github.connected) return
      try {
        set({ githubOwners: await github.ghOwners() })
      } catch (error) {
        fail(error)
      }
    },

    // Opens a pull request for any branch; it needn't be checked out. It is pushed first, since GitHub can
    // only review a branch that is on the remote.
    createPrFor: async (branch) => {
      const repo = get().repo
      if (!repo || get().busy) return
      const wasOpen = get().drawerOpen
      set({ busy: 'Opening pull request…' })
      try {
        const missing = await githubMissing()
        if (missing) {
          return toast('error', missing === 'no-cli' ? 'Opening a pull request needs the GitHub CLI. Install it from the New repository dialog, then try again.' : 'Sign in to GitHub first (from the New repository dialog), then try again.')
        }
        const primary = await branchops.primaryBranch(repo.path)
        if (branch === primary) return toast('info', `${branch} is the main branch. Open a pull request from another branch.`)
        await remote.pushBranch(repo.path, branch)
        const pr = await github.ghCreatePr(repo.path, primary, branch)
        await get().refresh()
        if (!wasOpen && get().drawerAutoOpened) set({ drawerOpen: false })
        if (pr.url) {
          get().openExternal(pr.url)
          toast('ok', `Pull request ready: ${branch} → ${primary}`)
        } else {
          toast('ok', `${branch} is pushed and ready for review.`)
        }
      } catch (error) {
        fail(error)
      } finally {
        set({ busy: null, progress: null, drawerAutoOpened: false })
      }
    },

    createRepo: async (options) => {
      set({ busy: options.publish ? 'Creating and publishing…' : 'Creating repository…' })
      try {
        const published = options.publish ? await github.ghCreateRepo(options) : null
        const info = await createRepo(options, published?.sshUrl ?? null)
        toast('ok', options.publish ? `Created and published ${info.name}` : `Created ${info.name}`)
        await get().openPath(info.path)
        return true
      } catch (error) {
        fail(error)
        return false
      } finally {
        set({ busy: null })
      }
    },

    cloneRepo: async (url, dir, name) => {
      // Cloning streams progress; the log reveals itself once that starts.
      const wasOpen = get().drawerOpen
      set({ busy: 'Cloning…' })
      try {
        const info = await cloneRepo(url, dir, name)
        toast('ok', `Cloned ${info.name}`)
        await get().openPath(info.path)
        if (!wasOpen && get().drawerAutoOpened) set({ drawerOpen: false })
        return true
      } catch (error) {
        fail(error)
        return false
      } finally {
        set({ busy: null, progress: null, drawerAutoOpened: false })
      }
    },

    studioPull: async () => {
      const repo = get().repo
      if (!repo) return { ok: false, message: 'No project is open.' }
      const before = repo.head.hash
      set({ busy: 'Getting the latest…' })
      try {
        await remote.pull(repo.path)
        await get().refresh()
        return { ok: true, message: before === get().repo?.head.hash ? "You're already up to date: nothing new." : 'Got the latest changes.' }
      } catch {
        return { ok: false, needsHuman: true, message: "The latest changes couldn't be brought in automatically: some may need combining with yours. Ask a teammate to help, or use full mode." }
      } finally {
        set({ busy: null, progress: null })
      }
    },

    studioNewBranch: async (name, from) => {
      const repo = get().repo
      if (!repo) return { ok: false, message: 'No project is open.' }
      const clean = sanitizeBranchName(name)
      if (!clean) return { ok: false, message: 'Type a name using letters or numbers.' }
      set({ busy: 'Starting new work…' })
      try {
        const base = from || (await branchops.primaryBranch(repo.path))
        await branchops.createBranch(repo.path, clean, base)
        await get().refresh()
        return { ok: true, message: `You're now working in "${clean}", started from "${base}". Your changes stay separate until you finish.` }
      } catch (error) {
        return { ok: false, message: messageOf(error) }
      } finally {
        set({ busy: null })
      }
    },

    studioSave: async (message) => {
      const repo = get().repo
      if (!repo) return { ok: false, message: 'No project is open.' }
      set({ busy: 'Saving your work…' })
      try {
        await branchops.stageAll(repo.path)
        await stage.createCommit(repo.path, message.trim() || 'Update', false)
        await branchops.pushCurrent(repo.path)
        await get().refresh()
        return { ok: true, message: 'Saved and uploaded.' }
      } catch (error) {
        await get().refresh()
        return { ok: false, needsHuman: true, message: `Saved on this computer, but uploading ran into a problem: ${messageOf(error)}` }
      } finally {
        set({ busy: null })
      }
    },

    // Finishing opens a pull request: Minimal Mode never merges on its own.
    studioFinish: async () => {
      const repo = get().repo
      if (!repo) return { ok: false, message: 'No project is open.' }
      const current = repo.head.branch
      if (!current) return { ok: false, message: 'You need to be on a piece of work to finish it.' }
      set({ busy: 'Sending for review…' })
      try {
        const primary = await branchops.primaryBranch(repo.path)
        if (primary === current) return { ok: false, message: `You're on the main project (${primary}). Start new work first, then finish it.` }
        const missing = await githubMissing()
        if (missing === 'no-cli') return { ok: false, needsGhInstall: true, message: 'Sending your work for review uses the GitHub CLI. It can be installed for you.' }
        if (missing) return { ok: false, needsGhAuth: true, message: 'Almost there: you just need to sign in to GitHub. The sign-in can be opened for you.' }
        // Make sure the branch is uploaded so there's something to review.
        await branchops.pushCurrent(repo.path)
        const pr = await github.ghCreatePr(repo.path, primary, current)
        await get().refresh()
        if (pr.url) get().openExternal(pr.url)
        return {
          ok: true,
          message: pr.url ? 'A review request (pull request) is open in your browser. A teammate can review it and add it to the main project.' : 'Your work is uploaded and ready for review.'
        }
      } catch (error) {
        return { ok: false, needsHuman: true, message: messageOf(error) }
      } finally {
        set({ busy: null })
      }
    },

    pollUpdates: async () => {
      const path = here()
      if (!path || get().busy) return
      try {
        // Without --progress, so the log doesn't open itself for a fetch nobody asked for.
        const fetched = await gitExec(path, ['fetch', '--all', '--prune'], undefined, { silent: true })
        if (fetched.code === 0 && here() === path) await get().refresh()
      } catch {
        // Offline, or no remote: nothing to say.
      }
    },

    stashChanges: async (paths = []) => {
      if (!here()) return false
      const note = await prompt({
        title: paths.length > 1 ? `Stash ${paths.length} files` : paths.length === 1 ? `Stash ${paths[0]}` : 'Stash changes',
        label: 'A note to find it by later (optional)',
        placeholder: `Work in progress on ${get().repo?.head.branch ?? 'a detached HEAD'}`,
        confirm: 'Stash',
        allowEmpty: true
      })
      if (note === null) return false
      let done = false
      await withStash(async (path) => {
        await stash.createStash(path, note, true, paths)
        done = true
        toast('ok', paths.length === 1 ? `Stashed ${paths[0]}` : 'Changes stashed')
      })
      return done
    },

    applyStash: (ref) =>
      withStash(async (path) => {
        await stash.applyStash(path, ref)
        toast('ok', 'Stash applied')
      }),

    popStash: (ref) =>
      withStash(async (path) => {
        await stash.popStash(path, ref)
        toast('ok', 'Stash applied and removed')
      }),

    dropStash: async (ref) => {
      const ok = await confirm({
        title: `Drop ${ref}?`,
        message: 'The changes in this stash are deleted. This cannot be undone.',
        confirm: 'Drop stash',
        danger: true
      })
      if (!ok) return
      await withStash(async (path) => {
        await stash.dropStash(path, ref)
        toast('ok', 'Stash dropped')
      })
    },

    // A manual toggle takes ownership: don't auto-restore over the user's choice.
    toggleDrawer: (open) => set((s) => ({ drawerOpen: open ?? !s.drawerOpen, drawerAutoOpened: false, drawerPeek: false })),

    runTerminal: async (command) => {
      const path = here()
      if (!path) return
      const typed = (entry: Pick<OpLogEntry, 'command' | 'code'> & Partial<OpLogEntry>) => {
        const full: OpLogEntry = { id: typedId--, cwd: path, ms: 0, at: Date.now(), ok: entry.code === 0, input: true, ...entry }
        set((s) => ({ opLog: [...s.opLog.slice(-499), full] }))
      }
      const parsed = parseGitCommand(command)
      if (!parsed.ok || !parsed.args) return typed({ command: command.trim() || command, code: 1, stderr: parsed.error })
      const title = `git ${parsed.args.join(' ')}`
      try {
        // Silent: the entry added here also carries the output, so the back end's own would be a duplicate.
        const result = await gitExec(path, parsed.args, undefined, { silent: true })
        typed({ command: title, code: result.code, stdout: result.stdout.trimEnd() || undefined, stderr: result.stderr.trim() || undefined })
        await get().refresh()
      } catch (error) {
        typed({ command: title, code: 1, stderr: messageOf(error) })
      }
    },

    copy: async (text, label) => {
      try {
        await navigator.clipboard.writeText(text)
        toast('ok', label ? `Copied ${label}` : 'Copied')
      } catch (error) {
        fail(error)
      }
    },

    toggleFav: (kind, id) => {
      const path = here()
      const favourites: Favourites = {
        repos: [...get().favourites.repos],
        branches: { ...get().favourites.branches },
        commits: { ...get().favourites.commits }
      }
      if (kind === 'repo') {
        favourites.repos = toggleIn(favourites.repos, id)
      } else if (path) {
        const bag = kind === 'branch' ? favourites.branches : favourites.commits
        bag[path] = toggleIn(bag[path] ?? [], id)
      }
      set({ favourites })
      saveSettings({ favourites })
    },

    isFav: (kind, id) => {
      const favourites = get().favourites
      if (kind === 'repo') return favourites.repos.includes(id)
      const path = here()
      if (!path) return false
      return ((kind === 'branch' ? favourites.branches : favourites.commits)[path] ?? []).includes(id)
    },

    setSize: (key, px) => {
      const layout = { ...get().layout, [key]: Math.round(px) }
      set({ layout })
      if (layoutTimer) clearTimeout(layoutTimer)
      layoutTimer = setTimeout(() => saveSettings({ layout }), 400)
    },

    focusCommit: (hash) => {
      // Refs carry a short hash; resolve to the full commit hash the graph rows use.
      const full = get().commits.find((commit) => commit.hash.startsWith(hash))?.hash ?? hash
      set({ view: 'history', pendingScroll: full })
      void get().selectCommit(full)
    },

    consumeScroll: () => set({ pendingScroll: null })
  }
})

/** How many files have changes, for the badge and the navigation. */
export function changeCount(status: WorkingStatus | null): number {
  return status ? status.staged.length + status.unstaged.length + status.conflicted.length : 0
}

/** Brings the Git module to the front; palette entries call this before acting. */
export function showGit() {
  useShell.getState().setModule('git')
}
