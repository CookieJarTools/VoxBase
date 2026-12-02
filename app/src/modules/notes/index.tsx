import { fuzzy } from '../../lib/format'
import { describeRef, links, registerAction, registerLinkKind, registerMentions, type LinkInfo } from '../../shell/links'
import type { ModuleDef, PaletteCommand } from '../../shell/modules'
import { useShell } from '../../shell/store'
import { api, type NoteMeta } from './api'
import { deleteNote, Nav } from './Nav'
import './notes.css'
import { useNotes } from './store'
import { View } from './View'

function onKey(event: KeyboardEvent): boolean {
  const store = useNotes.getState()
  const ctrl = event.ctrlKey || event.metaKey
  const key = event.key.toLowerCase()
  if (ctrl && !event.shiftKey && key === 'n') {
    void store.create()
    return true
  }
  if (ctrl && !event.shiftKey && key === 'e') {
    store.setMode(store.mode === 'edit' ? 'read' : 'edit')
    return true
  }
  if (ctrl && !event.shiftKey && key === 'g') {
    store.setScreen(store.screen === 'graph' ? 'note' : 'graph')
    return true
  }
  if (ctrl && !event.shiftKey && key === 'd') {
    void store.daily()
    return true
  }
  if (event.altKey && event.key === 'ArrowLeft') {
    store.back()
    return true
  }
  if (!ctrl && !event.altKey && event.key === '/') {
    document.querySelector<HTMLInputElement>('[data-note-search]')?.focus()
    return true
  }
  return false
}

function commands(): PaletteCommand[] {
  const store = useNotes.getState()
  const list: PaletteCommand[] = [
    { label: 'New note', hint: 'Ctrl N', icon: 'plus', run: () => void store.create() },
    { label: "Open today's note", hint: 'Ctrl D', icon: 'calendar', run: () => void store.daily() },
    { label: 'Show the notes graph', hint: 'Ctrl G', icon: 'graph', run: () => store.setScreen('graph') },
    ...(store.unlocked && store.notes.some((note) => note.locked) ? [{ label: 'Lock notes now', icon: 'lock' as const, run: () => void store.lockAll() }] : []),
    { label: store.mode === 'edit' ? 'Read this note' : 'Edit this note', hint: 'Ctrl E', icon: store.mode === 'edit' ? 'eye' : 'edit', run: () => store.setMode(store.mode === 'edit' ? 'read' : 'edit') }
  ]
  const open = store.note
  if (open) list.push({ label: `Delete the note ${open.title}`, icon: 'trash', run: () => void deleteNote(open) })
  for (const note of store.notes) {
    list.push({ label: note.title, hint: note.folder ? `Note in ${note.folder}` : 'Note', icon: note.locked ? 'lock' : 'note', run: () => void store.open(note.id) })
  }
  // A palette entry may be run from another module; bring this one forward first.
  return list.map((command) => ({ ...command, run: () => (useShell.getState().setModule('notes'), command.run()) }))
}

const info = (note: NoteMeta): LinkInfo => ({ ref: `note:${note.id}`, title: note.title, hint: note.folder || undefined, icon: note.locked ? 'lock' : 'note' })

async function library(): Promise<NoteMeta[]> {
  if (!useNotes.getState().loaded) await useNotes.getState().load()
  return useNotes.getState().notes
}

registerLinkKind({
  kind: 'note',
  label: 'Notes',
  icon: 'note',
  describe: async (id) => {
    const note = (await library()).find((entry) => String(entry.id) === id)
    return note ? info(note) : null
  },
  // `note:5` is a note by id. `note:=Title` is a `[[Title]]` link written somewhere outside the notes:
  // it opens the note with that title, creating it if there is none.
  open: async (id) => {
    await library()
    if (id.startsWith('=')) return useNotes.getState().follow(id.slice(1))
    await useNotes.getState().open(Number(id))
  },
  search: async (query) => {
    const notes = await library()
    if (!query) return [...notes].sort((a, b) => b.updated - a.updated).slice(0, 8).map(info)
    return notes
      .map((note) => ({ note, score: fuzzy(query, note.title) }))
      .filter((match) => match.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map((match) => info(match.note))
  }
})

registerAction(['mail', 'commit', 'file', 'project', 'repo'], {
  label: 'Write a note about this',
  icon: 'note',
  run: async (id) => {
    // The action is registered once for several kinds; the kind is found by asking each in turn.
    const refs = ['mail', 'commit', 'file', 'project', 'repo'].map((kind) => `${kind}:${id}`)
    const described = await Promise.all(refs.map((ref) => describeRef(ref)))
    const source = described.find((entry) => entry !== null)
    await library()
    useShell.getState().setModule('notes')
    await useNotes.getState().create('', source ? source.title.replace(/[\[\]|#]/g, ' ').trim().slice(0, 80) : '')
    const note = useNotes.getState().note
    if (note && source) await links.add(`note:${note.id}`, source.ref)
  }
})

registerMentions({ label: 'Mentioned in notes', find: async (text) => (await api.mentioning(text)).map(info) })

const module: ModuleDef = { id: 'notes', label: 'Notes', icon: 'note', View, Nav, commands, onKey }

export default module
