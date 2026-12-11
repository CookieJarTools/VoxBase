import { create } from 'zustand'
import { messageOf } from '../../../lib/backend'
import { toast as shellToast, useShell, type MenuEntry } from '../../../shell/store'
import { ipc } from '../lib/ipc'
import { baseName, isInside, samePath } from '../lib/paths'
import { isMarkdown } from '../lib/languages'
import { getView } from '../editor/views'
import { getShared, onShared, setShared } from './shared'

/** Tabs of Search Everywhere, plus the single-purpose popups that share its window. */
export type SearchMode = 'all' | 'types' | 'files' | 'symbols' | 'actions' | 'text' | 'structure' | 'line' | 'recent'

export type MarkdownMode = 'edit' | 'split' | 'preview'
export type ServerState = 'starting' | 'ready' | 'missing' | 'failed' | 'stopped'

export interface Tab {
  path: string
  name: string
  /** Contents when the tab was opened; the live text lives in the tab's EditorView. */
  initialText: string
  /** Which side of a split it's in (left when unset). */
  pane?: Pane
  /** Set for a side-by-side comparison rather than a file. */
  diff?: DiffSpec
}

export type Pane = 0 | 1

/** Two texts compared side by side. The right one is a file on disk when `path` is set. */
export interface DiffSpec {
  leftTitle: string
  left: string
  rightTitle: string
  right: string
  path?: string
}

export const isFileTab = (t: Tab) => !t.diff

/**
 * Keeps each pane's active tab pointing at a tab in that pane, falls back to
 * the other pane when the focused one empties, and derives `active`.
 */
export function settlePanes(tabs: Tab[], paneActive: [string | null, string | null], focused: Pane) {
  const settled: [string | null, string | null] = [null, null]
  for (const p of [0, 1] as Pane[]) {
    const own = tabs.filter((t) => (t.pane ?? 0) === p)
    settled[p] = own.some((t) => t.path === paneActive[p]) ? paneActive[p] : (own[0]?.path ?? null)
  }
  // The right pane closes when it has nothing left; its neighbour takes over.
  let focusedPane: Pane = settled[focused] ? focused : focused === 1 ? 0 : 1
  if (!settled[focusedPane]) focusedPane = 0
  return { paneActive: settled, focusedPane, active: settled[focusedPane] }
}

/** The tab next to `path` within its pane, for when it closes. */
function neighbour(tabs: Tab[], path: string): string | null {
  const tab = tabs.find((t) => t.path === path)
  const own = tabs.filter((t) => (t.pane ?? 0) === (tab?.pane ?? 0))
  const i = own.findIndex((t) => t.path === path)
  return (own[i + 1] ?? own[i - 1])?.path ?? null
}

/** A row of a right-click menu. The shell draws it; headers only split the list into groups. */
export interface MenuItem {
  label?: string
  type?: 'divider' | 'header'
  /** A shortcut or a note; the shell's menu doesn't show one, so it is left out there. */
  hint?: string
  danger?: boolean
  onSelect?: () => void
}

/** Whisk's menu rows as the shell's: a header becomes a divider, and dividers never double up or lead. */
export function toMenuEntries(items: MenuItem[]): MenuEntry[] {
  const entries: MenuEntry[] = []
  for (const item of items) {
    if (item.type) {
      if (entries.length && entries[entries.length - 1] !== 'divider') entries.push('divider')
    } else if (item.label && item.onSelect) {
      entries.push({ label: item.label, danger: item.danger, run: item.onSelect })
    }
  }
  while (entries[entries.length - 1] === 'divider') entries.pop()
  return entries
}

export interface Problems {
  errors: number
  warnings: number
  infos: number
}

export interface CursorInfo {
  line: number
  col: number
  /** Declarations around the cursor, outermost first; depth picks the lane colour. */
  crumbs: { name: string; depth: number }[]
}

interface State {
  root: string | null
  /** Folders kept in the project switcher, in the order they were added; they stay until removed. */
  projects: string[]
  /** Recent folders, shared with Whisk. */
  recent: string[]
  expanded: Record<string, boolean>
  tabs: Tab[]
  /** The focused pane's active tab. */
  active: string | null
  /** Each pane's active tab; the right one is null when the editor isn't split. */
  paneActive: [string | null, string | null]
  focusedPane: Pane
  dirty: Record<string, boolean>
  cursor: CursorInfo | null
  /** Problem counts per open file, from the language server. */
  problems: Record<string, Problems>
  markdownMode: MarkdownMode
  markdownText: Record<string, string>
  servers: Record<string, { state: ServerState; message?: string }>
  /** Search Everywhere; the shell's own palette is a different thing. */
  palette: { open: boolean; mode: SearchMode; query: string }
  showHidden: boolean
  treeVersion: number
  settingsOpen: boolean
  /** Which Settings page to show when it opens. */
  settingsSection: string | null
  wizardOpen: boolean
  /** The project switcher's list, open under its button in the sidebar. */
  projectPicker: boolean

  openFolder(path: string): void
  closeFolder(): void
  /** Takes a folder out of the project switcher (and the recent folders); it doesn't close it. */
  removeProject(path: string): void
  setProjectPicker(open: boolean): void
  toggleDir(path: string): void
  openFile(path: string): Promise<boolean>
  closeTab(path: string): void
  setActive(path: string): void
  /** Moves a tab to the left or right pane, splitting the editor if needed. */
  moveToPane(path: string, pane: Pane): void
  focusPane(pane: Pane): void
  /** Opens (or replaces) a side-by-side comparison tab. */
  openDiff(key: string, title: string, spec: DiffSpec): void
  setDirty(path: string, dirty: boolean): void
  setCursor(cursor: CursorInfo | null): void
  setProblems(path: string, problems: Problems): void
  setMarkdownMode(mode: MarkdownMode): void
  setMarkdownText(path: string, text: string): void
  setServer(key: string, state: ServerState, message?: string): void
  openPalette(mode?: SearchMode, query?: string): void
  closePalette(): void
  openMenu(x: number, y: number, items: MenuItem[]): void
  /** Shows a message through the shell. */
  toast(message: unknown, kind?: 'info' | 'success' | 'error'): void
  setShowHidden(show: boolean): void
  refreshTree(): void
  setSettingsOpen(open: boolean, section?: string): void
  setWizardOpen(open: boolean): void
  /** After a file or folder was renamed or moved: its open tabs follow it. */
  renamePath(from: string, to: string): void
  /** After a file or folder was deleted: its tabs close. */
  removePath(path: string): void
  expandTo(paths: string[]): void
}

const RECENT_KEY = 'whisk.recent'
const ROOT_KEY = 'voxbase.editor.root'
const PROJECTS_KEY = 'voxbase.editor.projects'
const HIDDEN_KEY = 'whisk.showHidden'

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function saveJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage can be unavailable; the app works without it.
  }
}

/** `\\?\F:\Dev` → `F:\Dev`: Windows long-path form confuses path comparisons and language servers. */
function withoutLongPathPrefix(path: string): string {
  return path.startsWith('\\\\?\\') ? path.slice(4) : path
}

const initialRoot = ((r) => (r ? withoutLongPathPrefix(r) : null))(loadJson<string | null>(ROOT_KEY, null))

export const useStore = create<State>((set, get) => ({
  root: initialRoot,
  // Before there was a list, the one open folder was the project.
  projects: loadJson<string[] | null>(PROJECTS_KEY, null) ?? (initialRoot ? [initialRoot] : []),
  recent: getShared<string[]>(RECENT_KEY, []),
  expanded: {},
  tabs: [],
  active: null,
  paneActive: [null, null],
  focusedPane: 0,
  dirty: {},
  cursor: null,
  problems: {},
  markdownMode: 'split',
  markdownText: {},
  servers: {},
  palette: { open: false, mode: 'all', query: '' },
  showHidden: getShared<boolean>(HIDDEN_KEY, false),
  treeVersion: 0,
  settingsOpen: false,
  settingsSection: null,
  wizardOpen: false,
  projectPicker: false,

  openFolder(rawPath) {
    const path = withoutLongPathPrefix(rawPath)
    const recent = [path, ...get().recent.filter((p) => !samePath(p, path)).map(withoutLongPathPrefix)].slice(0, 8)
    setShared(RECENT_KEY, recent)
    saveJson(ROOT_KEY, path)
    const known = get().projects.some((p) => samePath(p, path))
    const projects = known ? get().projects : [...get().projects, path]
    if (!known) saveJson(PROJECTS_KEY, projects)
    set({ root: path, projects, recent, expanded: { [path]: true }, tabs: [], active: null, paneActive: [null, null], focusedPane: 0, dirty: {}, cursor: null })
  },

  closeFolder() {
    saveJson(ROOT_KEY, null)
    set({ root: null, tabs: [], active: null, paneActive: [null, null], focusedPane: 0, dirty: {}, cursor: null })
  },

  removeProject(path) {
    const projects = get().projects.filter((p) => !samePath(p, path))
    const recent = get().recent.filter((p) => !samePath(p, path))
    saveJson(PROJECTS_KEY, projects)
    if (recent.length !== get().recent.length) setShared(RECENT_KEY, recent)
    set({ projects, recent })
  },

  setProjectPicker: (open) => set({ projectPicker: open }),

  toggleDir(path) {
    set((s) => ({ expanded: { ...s.expanded, [path]: !s.expanded[path] } }))
  },

  async openFile(path) {
    const existing = get().tabs.find((t) => samePath(t.path, path))
    if (existing) {
      get().setActive(existing.path)
      return true
    }
    try {
      const text = await ipc.readText(path)
      set((s) => {
        const tab: Tab = { path, name: baseName(path), initialText: text, pane: s.focusedPane }
        const paneActive: [string | null, string | null] = [...s.paneActive]
        paneActive[s.focusedPane] = path
        const tabs = [...s.tabs, tab]
        return {
          tabs,
          ...settlePanes(tabs, paneActive, s.focusedPane),
          markdownText: isMarkdown(path) ? { ...s.markdownText, [path]: text } : s.markdownText
        }
      })
      return true
    } catch (e) {
      get().toast(e, 'error')
      return false
    }
  },

  closeTab(path) {
    set((s) => {
      const tab = s.tabs.find((t) => t.path === path)
      const paneActive: [string | null, string | null] = [...s.paneActive]
      const pane = tab?.pane ?? 0
      if (paneActive[pane] === path) paneActive[pane] = neighbour(s.tabs, path)
      const tabs = s.tabs.filter((t) => t.path !== path)
      const dirty = { ...s.dirty }
      delete dirty[path]
      const settled = settlePanes(tabs, paneActive, s.focusedPane)
      return { tabs, ...settled, dirty, cursor: settled.active ? s.cursor : null }
    })
  },

  setActive: (path) =>
    set((s) => {
      const pane = s.tabs.find((t) => t.path === path)?.pane ?? 0
      const paneActive: [string | null, string | null] = [...s.paneActive]
      paneActive[pane] = path
      return settlePanes(s.tabs, paneActive, pane)
    }),

  moveToPane: (path, pane) =>
    set((s) => {
      const tab = s.tabs.find((t) => t.path === path)
      if (!tab || (tab.pane ?? 0) === pane) return s
      const paneActive: [string | null, string | null] = [...s.paneActive]
      const from = tab.pane ?? 0
      if (paneActive[from] === path) paneActive[from] = neighbour(s.tabs, path)
      paneActive[pane] = path
      const tabs = s.tabs.map((t) => (t.path === path ? { ...t, pane } : t))
      return { tabs, ...settlePanes(tabs, paneActive, pane) }
    }),

  focusPane: (pane) => set((s) => (s.paneActive[pane] ? settlePanes(s.tabs, s.paneActive, pane) : s)),

  openDiff(key, title, spec) {
    set((s) => {
      const path = `diff:${key}`
      const tab: Tab = { path, name: title, initialText: '', diff: spec, pane: s.focusedPane }
      const exists = s.tabs.some((t) => t.path === path)
      const tabs = exists ? s.tabs.map((t) => (t.path === path ? { ...tab, pane: t.pane } : t)) : [...s.tabs, tab]
      const paneActive: [string | null, string | null] = [...s.paneActive]
      const pane = tabs.find((t) => t.path === path)!.pane ?? 0
      paneActive[pane] = path
      return { tabs, ...settlePanes(tabs, paneActive, pane) }
    })
  },
  setDirty: (path, dirty) => set((s) => (s.dirty[path] === dirty ? s : { dirty: { ...s.dirty, [path]: dirty } })),
  setCursor: (cursor) => set({ cursor }),
  setProblems: (path, problems) => set((s) => ({ problems: { ...s.problems, [path]: problems } })),
  setMarkdownMode: (mode) => set({ markdownMode: mode }),
  setMarkdownText: (path, text) => set((s) => ({ markdownText: { ...s.markdownText, [path]: text } })),
  setServer: (key, state, message) => set((s) => ({ servers: { ...s.servers, [key]: { state, message } } })),
  openPalette: (mode = 'all', query = '') => set({ palette: { open: true, mode, query } }),
  closePalette: () => set((s) => ({ palette: { ...s.palette, open: false } })),
  openMenu(x, y, items) {
    const entries = toMenuEntries(items)
    if (entries.length) useShell.getState().openMenu(x, y, entries)
  },

  toast: (message, kind = 'info') => shellToast(kind === 'success' ? 'ok' : kind, messageOf(message)),

  setShowHidden(show) {
    setShared(HIDDEN_KEY, show)
    set({ showHidden: show })
  },
  refreshTree: () => set((s) => ({ treeVersion: s.treeVersion + 1 })),
  setSettingsOpen: (open, section) => set({ settingsOpen: open, settingsSection: section ?? null }),
  setWizardOpen: (open) => set({ wizardOpen: open }),
  renamePath(from, to) {
    set((s) => {
      const moved = (path: string) => (samePath(path, from) ? to : isInside(from, path) ? to + path.slice(from.length) : path)
      const swap = (path: string | null) => (path ? moved(path) : path)
      const rekey = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).map(([path, value]) => [moved(path), value]))
      const tabs = s.tabs.map((t) => (isFileTab(t) && moved(t.path) !== t.path ? { ...t, path: moved(t.path), name: baseName(moved(t.path)), initialText: getView(t.path)?.state.doc.toString() ?? t.initialText } : t))
      return {
        tabs,
        active: swap(s.active),
        paneActive: [swap(s.paneActive[0]), swap(s.paneActive[1])],
        dirty: rekey(s.dirty),
        expanded: rekey(s.expanded),
        markdownText: rekey(s.markdownText),
        problems: rekey(s.problems),
        treeVersion: s.treeVersion + 1
      }
    })
  },
  removePath(path) {
    for (const tab of get().tabs) {
      if (isFileTab(tab) && (samePath(tab.path, path) || isInside(path, tab.path))) get().closeTab(tab.path)
    }
    get().refreshTree()
  },
  expandTo(paths) {
    set((s) => (paths.every((p) => s.expanded[p]) ? s : { expanded: { ...s.expanded, ...Object.fromEntries(paths.map((p) => [p, true])) } }))
  }
}))

// Recent folders and hidden files are shared with Whisk; a change made there shows here.
onShared(() => useStore.setState({ recent: getShared<string[]>(RECENT_KEY, []), showHidden: getShared<boolean>(HIDDEN_KEY, false) }))
