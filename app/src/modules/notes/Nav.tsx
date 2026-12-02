import { Icon } from '../../shell/Icon'
import { actionsFor } from '../../shell/links'
import { confirm, menuAt, prompt, type MenuEntry } from '../../shell/store'
import type { NoteMeta } from './api'
import { useNotes } from './store'

export async function deleteNote(note: NoteMeta) {
  const ok = await confirm({ title: `Delete ${note.title}?`, message: "The note is deleted. Links to it in other notes stay, pointing at nothing. This can't be undone.", confirm: 'Delete note', danger: true })
  if (ok) void useNotes.getState().remove(note.id)
}

export async function renameNote(note: NoteMeta) {
  const title = await prompt({ title: 'Rename note', label: 'Title', value: note.title, confirm: 'Rename note' })
  if (title && title !== note.title) void useNotes.getState().change(note.id, { title })
}

export async function moveNote(note: NoteMeta) {
  const folder = await prompt({ title: `Move ${note.title}`, label: 'Folder', value: note.folder, placeholder: 'projects/voxbase', confirm: 'Move note' })
  if (folder !== null && folder !== note.folder) void useNotes.getState().change(note.id, { folder })
}

/** Locking is offered where the system can check who is there. A locked note has to be open before its lock comes off. */
function lockEntries(note: NoteMeta): MenuEntry[] {
  const store = useNotes.getState()
  if (store.method === null) return []
  if (!note.locked) return [{ label: 'Lock note', icon: 'lock', run: () => store.lockNote(note) }]
  if (!store.unlocked) return [{ label: 'Unlock notes', icon: 'lock', run: () => void store.open(note.id) }]
  return [
    { label: 'Remove lock', icon: 'lock', run: () => void store.change(note.id, { locked: false }) },
    { label: 'Lock notes now', icon: 'lock', run: () => void store.lockAll() }
  ]
}

export function noteMenu(note: NoteMeta): MenuEntry[] {
  const store = useNotes.getState()
  return [
    { label: note.pinned ? 'Unpin' : 'Pin', icon: 'pin', run: () => void store.change(note.id, { pinned: !note.pinned }) },
    ...lockEntries(note),
    { label: 'Rename', icon: 'edit', run: () => void renameNote(note) },
    { label: 'Move to folder', icon: 'folder', run: () => void moveNote(note) },
    { label: 'Copy link', icon: 'link', run: () => void navigator.clipboard?.writeText(`[[${note.title}]]`) },
    ...actionsFor(`note:${note.id}`),
    'divider',
    { label: 'Delete note', icon: 'trash', danger: true, run: () => void deleteNote(note) }
  ]
}

async function newFolder(parent: string) {
  const name = await prompt({ title: 'New folder', label: 'Name', confirm: 'Create folder' })
  if (name) void useNotes.getState().createFolder(parent ? `${parent}/${name}` : name)
}

function folderMenu(path: string, count: number): MenuEntry[] {
  const store = useNotes.getState()
  const name = path.split('/').pop() ?? path
  return [
    { label: 'New note here', icon: 'plus', run: () => void store.create(path) },
    { label: 'New folder here', icon: 'folder', run: () => void newFolder(path) },
    {
      label: 'Rename folder',
      icon: 'edit',
      run: async () => {
        const renamed = await prompt({ title: 'Rename folder', label: 'Path', value: path, confirm: 'Rename folder' })
        if (renamed && renamed !== path) void store.renameFolder(path, renamed)
      }
    },
    'divider',
    {
      label: 'Delete folder',
      icon: 'trash',
      danger: true,
      run: async () => {
        const ok = await confirm({
          title: `Delete the folder ${name}?`,
          message: count ? `Its ${count} ${count === 1 ? 'note is' : 'notes are'} kept and moved up a level.` : 'It has no notes.',
          confirm: 'Delete folder',
          danger: true
        })
        if (ok) void store.deleteFolder(path)
      }
    }
  ]
}

function NoteItem({ note, depth }: { note: NoteMeta; depth: number }) {
  const active = useNotes((s) => (s.note ?? s.sealed)?.id === note.id && s.screen === 'note')
  return (
    <button
      className={`nav-item ${active ? 'active' : ''}`}
      style={{ paddingLeft: 8 + depth * 14 }}
      onClick={() => void useNotes.getState().open(note.id)}
      onContextMenu={(event) => menuAt(event, noteMenu(note))}
    >
      <Icon name={note.locked ? 'lock' : 'note'} size={15} />
      <span className="nav-label">{note.title}</span>
    </button>
  )
}

function Folder({ path, depth }: { path: string; depth: number }) {
  const notes = useNotes((s) => s.notes)
  const folders = useNotes((s) => s.folders)
  const open = useNotes((s) => !s.collapsed.includes(path))
  const name = path.split('/').pop() ?? path
  const inside = notes.filter((note) => note.folder === path || note.folder.startsWith(`${path}/`)).length
  const children = folders.filter((folder) => folder.startsWith(`${path}/`) && !folder.slice(path.length + 1).includes('/'))
  return (
    <>
      <button
        className="nav-item"
        style={{ paddingLeft: 8 + depth * 14 }}
        aria-expanded={open}
        onClick={() => useNotes.getState().toggleFolder(path)}
        onContextMenu={(event) => menuAt(event, folderMenu(path, inside))}
      >
        <Icon name={open ? 'chevronDown' : 'chevron'} size={13} />
        <span className="nav-label">{name}</span>
        <span className="nav-count">{inside || ''}</span>
      </button>
      {open && (
        <>
          {children.map((child) => (
            <Folder key={child} path={child} depth={depth + 1} />
          ))}
          {notes
            .filter((note) => note.folder === path)
            .map((note) => (
              <NoteItem key={note.id} note={note} depth={depth + 1} />
            ))}
        </>
      )}
    </>
  )
}

export function Nav() {
  const notes = useNotes((s) => s.notes)
  const folders = useNotes((s) => s.folders)
  const query = useNotes((s) => s.query)
  const hits = useNotes((s) => s.hits)
  const tag = useNotes((s) => s.tag)
  const screen = useNotes((s) => s.screen)
  const unlocked = useNotes((s) => s.unlocked)
  const store = useNotes.getState()

  const tags = new Map<string, number>()
  for (const note of notes) for (const name of note.tags) tags.set(name, (tags.get(name) ?? 0) + 1)
  const pinned = notes.filter((note) => note.pinned)

  return (
    <>
      <label className="search note-search">
        <Icon name="search" size={14} />
        <input data-note-search aria-label="Search notes" placeholder="Search notes" value={query} onChange={(event) => store.search(event.target.value)} onKeyDown={(event) => event.key === 'Escape' && (store.search(''), event.currentTarget.blur())} />
      </label>

      {query.trim() ? (
        <>
          <div className="nav-heading">{hits.length ? `${hits.length} ${hits.length === 1 ? 'result' : 'results'}` : 'No notes match'}</div>
          {hits.map((hit) => (
            <button key={hit.id} className="note-hit" onClick={() => void store.open(hit.id)}>
              <span className="note-hit-title">{hit.title}</span>
              <span className="note-hit-snippet">
                {hit.snippet.split(/[\u0001\u0002]/).map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part))}
              </span>
            </button>
          ))}
        </>
      ) : (
        <>
          <button className="nav-item" onClick={() => void store.daily()}>
            <Icon name="calendar" size={15} />
            <span className="nav-label">Today's note</span>
          </button>
          <button className={`nav-item ${screen === 'graph' ? 'active' : ''}`} onClick={() => store.setScreen(screen === 'graph' ? 'note' : 'graph')}>
            <Icon name="graph" size={15} />
            <span className="nav-label">Graph</span>
          </button>
          {unlocked && notes.some((note) => note.locked) && (
            <button className="nav-item" title="Close the locked notes again" onClick={() => void store.lockAll()}>
              <Icon name="lock" size={15} />
              <span className="nav-label">Lock notes now</span>
            </button>
          )}

          {pinned.length > 0 && <div className="nav-heading">Pinned</div>}
          {pinned.map((note) => (
            <NoteItem key={`pin${note.id}`} note={note} depth={0} />
          ))}

          <div className="nav-heading">
            {tag ? `Tagged #${tag}` : 'Notes'}
            {tag ? (
              <button className="icon-btn" style={{ opacity: 1 }} title="Show all notes" onClick={() => store.setTag(null)}>
                <Icon name="close" size={13} />
              </button>
            ) : (
              <>
                <button className="icon-btn" title="New folder" onClick={() => void newFolder('')}>
                  <Icon name="folder" size={14} />
                </button>
                <button className="icon-btn" style={{ marginLeft: 0 }} title="New note (Ctrl N)" onClick={() => void store.create()}>
                  <Icon name="plus" size={14} />
                </button>
              </>
            )}
          </div>
          {tag ? (
            notes.filter((note) => note.tags.includes(tag)).map((note) => <NoteItem key={note.id} note={note} depth={0} />)
          ) : (
            <>
              {folders
                .filter((folder) => !folder.includes('/'))
                .map((folder) => (
                  <Folder key={folder} path={folder} depth={0} />
                ))}
              {notes
                .filter((note) => note.folder === '')
                .map((note) => (
                  <NoteItem key={note.id} note={note} depth={0} />
                ))}
              {notes.length === 0 && <div className="nav-note">No notes yet</div>}
            </>
          )}

          {tags.size > 0 && <div className="nav-heading">Tags</div>}
          {[...tags.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, count]) => (
              <button key={name} className={`nav-item ${tag === name ? 'active' : ''}`} aria-pressed={tag === name} onClick={() => store.setTag(tag === name ? null : name)}>
                <Icon name="hash" size={14} />
                <span className="nav-label">{name}</span>
                <span className="nav-count">{count}</span>
              </button>
            ))}
        </>
      )}
    </>
  )
}
