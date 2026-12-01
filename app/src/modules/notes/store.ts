import { create } from 'zustand'
import { fail } from '../../shell/store'
import { api, type Hit, type Note, type NoteMeta, type NotePatch } from './api'

interface NotesState {
  loaded: boolean
  notes: NoteMeta[]
  folders: string[]
  /** The note on screen, with its text. */
  note: Note | null
  /** True while the text on screen is newer than what is stored. */
  dirty: boolean
  screen: 'note' | 'graph'
  mode: 'edit' | 'read'
  showLinks: boolean
  tag: string | null
  query: string
  hits: Hit[]
  collapsed: string[]
  /** Notes visited before this one, for going back. */
  trail: number[]

  load(): Promise<void>
  open(id: number, remember?: boolean): Promise<void>
  /** Follows a `[[link]]`: opens the note with that title, creating it if there is none. */
  follow(title: string): Promise<void>
  back(): void
  create(folder?: string, title?: string): Promise<void>
  daily(): Promise<void>
  setBody(body: string): void
  flush(): Promise<void>
  change(id: number, patch: NotePatch): Promise<boolean>
  remove(id: number): Promise<void>
  createFolder(path: string): Promise<void>
  renameFolder(from: string, to: string): Promise<void>
  deleteFolder(path: string): Promise<void>
  setScreen(screen: NotesState['screen']): void
  setMode(mode: NotesState['mode']): void
  setShowLinks(show: boolean): void
  setTag(tag: string | null): void
  toggleFolder(path: string): void
  search(query: string): void
}

const PREFS_KEY = 'voxbase.notes.prefs'

interface Prefs {
  last: number | null
  mode: 'edit' | 'read'
  showLinks: boolean
  collapsed: string[]
}

function prefs(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null')
    if (saved) return { last: saved.last ?? null, mode: saved.mode === 'read' ? 'read' : 'edit', showLinks: saved.showLinks !== false, collapsed: saved.collapsed ?? [] }
  } catch {
    // A damaged entry falls back to the defaults.
  }
  return { last: null, mode: 'edit', showLinks: true, collapsed: [] }
}

const meta = ({ body: _body, ...rest }: Note): NoteMeta => rest
const byTitle = (a: NoteMeta, b: NoteMeta) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })

let saveTimer: ReturnType<typeof setTimeout> | undefined
let searchRun = 0

export const useNotes = create<NotesState>((set, get) => {
  const start = prefs()
  const persist = () => {
    const { note, mode, showLinks, collapsed } = get()
    localStorage.setItem(PREFS_KEY, JSON.stringify({ last: note?.id ?? null, mode, showLinks, collapsed }))
  }
  const put = (note: Note) =>
    set((state) => ({
      notes: [...state.notes.filter((other) => other.id !== note.id), meta(note)].sort(byTitle),
      note: state.note?.id === note.id ? { ...note, body: state.dirty ? state.note.body : note.body } : state.note
    }))

  return {
    loaded: false,
    notes: [],
    folders: [],
    note: null,
    dirty: false,
    screen: 'note',
    mode: start.mode,
    showLinks: start.showLinks,
    tag: null,
    query: '',
    hits: [],
    collapsed: start.collapsed,
    trail: [],

    load: async () => {
      try {
        const library = await api.library()
        const first = !get().loaded
        set({ ...library, loaded: true })
        // Come back to the note that was open last time.
        if (first && start.last !== null && library.notes.some((note) => note.id === start.last)) await get().open(start.last, false)
      } catch (error) {
        set({ loaded: true })
        fail(error)
      }
    },

    open: async (id, remember = true) => {
      const current = get().note
      if (current?.id === id) return set({ screen: 'note' })
      await get().flush()
      try {
        const note = await api.get(id)
        set((state) => ({ note, dirty: false, screen: 'note', trail: remember && current ? [...state.trail.slice(-49), current.id] : state.trail }))
        persist()
      } catch (error) {
        fail(error)
      }
    },

    follow: async (title) => {
      const existing = get().notes.find((note) => note.title.toLowerCase() === title.trim().toLowerCase())
      if (existing) return get().open(existing.id)
      // A link to a note that doesn't exist yet makes it, beside the note it was followed from.
      await get().create(get().note?.folder ?? '', title)
    },

    back: () => {
      const { trail, notes } = get()
      const previous = [...trail].reverse().find((id) => notes.some((note) => note.id === id))
      if (previous === undefined) return
      set({ trail: trail.slice(0, trail.lastIndexOf(previous)) })
      void get().open(previous, false)
    },

    create: async (folder = '', title = '') => {
      await get().flush()
      try {
        const current = get().note
        const note = await api.create(title, folder)
        set((state) => ({
          notes: [...state.notes, meta(note)].sort(byTitle),
          folders: folder && !state.folders.includes(folder) ? [...state.folders, folder].sort() : state.folders,
          note,
          dirty: false,
          screen: 'note',
          mode: 'edit',
          trail: current ? [...state.trail.slice(-49), current.id] : state.trail
        }))
        persist()
      } catch (error) {
        fail(error)
      }
    },

    daily: async () => {
      const now = new Date()
      const pad = (value: number) => String(value).padStart(2, '0')
      const title = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
      const existing = get().notes.find((note) => note.title === title)
      if (existing) return get().open(existing.id)
      await get().create('Daily', title)
    },

    setBody: (body) => {
      const { note } = get()
      if (!note || note.body === body) return
      set({ note: { ...note, body }, dirty: true })
      clearTimeout(saveTimer)
      saveTimer = setTimeout(() => void get().flush(), 700)
    },

    flush: async () => {
      clearTimeout(saveTimer)
      const { note, dirty } = get()
      if (!note || !dirty) return
      const sent = note.body
      try {
        const saved = await api.update(note.id, { body: sent })
        // Typing may have gone on while this was being stored.
        const stillCurrent = get().note?.id === note.id && get().note?.body === sent
        if (stillCurrent) set({ dirty: false })
        put(saved)
      } catch (error) {
        fail(error)
      }
    },

    change: async (id, patch) => {
      if (get().note?.id === id) await get().flush()
      try {
        const saved = await api.update(id, patch)
        put(saved)
        // A rename rewrites links in other notes, and a move may bring a folder into being.
        if (patch.title !== undefined || patch.folder !== undefined) {
          const library = await api.library()
          set(library)
        }
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },

    remove: async (id) => {
      try {
        await api.remove(id)
        set((state) => ({
          notes: state.notes.filter((note) => note.id !== id),
          note: state.note?.id === id ? null : state.note,
          dirty: state.note?.id === id ? false : state.dirty,
          trail: state.trail.filter((other) => other !== id)
        }))
        persist()
      } catch (error) {
        fail(error)
      }
    },

    createFolder: async (path) => {
      try {
        await api.createFolder(path)
        set(await api.library())
      } catch (error) {
        fail(error)
      }
    },
    renameFolder: async (from, to) => {
      try {
        await api.renameFolder(from, to)
        const library = await api.library()
        const open = get().note
        set({ ...library, note: open ? { ...open, folder: library.notes.find((note) => note.id === open.id)?.folder ?? open.folder } : null })
      } catch (error) {
        fail(error)
      }
    },
    deleteFolder: async (path) => {
      try {
        await api.deleteFolder(path)
        const library = await api.library()
        const open = get().note
        set({ ...library, note: open ? { ...open, folder: library.notes.find((note) => note.id === open.id)?.folder ?? open.folder } : null })
      } catch (error) {
        fail(error)
      }
    },

    setScreen: (screen) => set({ screen }),
    setMode: (mode) => {
      set({ mode })
      persist()
    },
    setShowLinks: (showLinks) => {
      set({ showLinks })
      persist()
    },
    setTag: (tag) => set({ tag }),
    toggleFolder: (path) => {
      set((state) => ({ collapsed: state.collapsed.includes(path) ? state.collapsed.filter((other) => other !== path) : [...state.collapsed, path] }))
      persist()
    },

    search: (query) => {
      set({ query })
      const run = ++searchRun
      if (!query.trim()) return set({ hits: [] })
      api
        .search(query)
        .then((hits) => run === searchRun && set({ hits }))
        .catch(fail)
    }
  }
})

/** The notes that link to this title. */
export function backlinks(notes: NoteMeta[], title: string): NoteMeta[] {
  const wanted = title.toLowerCase()
  return notes.filter((note) => note.links.some((link) => link.toLowerCase() === wanted))
}
