import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ago } from '../../lib/format'
import { call } from '../../lib/backend'
import { Icon } from '../../shell/Icon'
import { Linked, RefRow } from '../../shell/Linked'
import { describeRef, issueKeyPattern, links, openRef, useMentions, type LinkInfo } from '../../shell/links'
import { Prose, type Pictures } from '../../shell/Prose'
import { fail, menuAt } from '../../shell/store'
import type { Note, NoteMeta } from './api'
import { Editor } from './Editor'
import { Graph } from './Graph'
import { imageUrl, showImages } from './images'
import { noteMenu } from './Nav'
import { backlinks, useNotes } from './store'

const pictures: Pictures = { show: showImages, open: (id) => useNotes.getState().viewPicture(id) }

export function View() {
  const loaded = useNotes((s) => s.loaded)
  const note = useNotes((s) => s.note)
  const sealed = useNotes((s) => s.sealed)
  const screen = useNotes((s) => s.screen)
  const count = useNotes((s) => s.notes.length)
  const locking = useNotes((s) => s.locking)
  const picture = useNotes((s) => s.picture)

  useEffect(() => {
    void useNotes.getState().load()
    // Nothing typed is lost when the window closes or another module comes forward.
    const save = () => void useNotes.getState().flush()
    window.addEventListener('blur', save)
    window.addEventListener('beforeunload', save)
    return () => {
      window.removeEventListener('blur', save)
      window.removeEventListener('beforeunload', save)
    }
  }, [])

  if (!loaded) return <div className="view notes" />
  return (
    <div className="view notes">
      {screen === 'graph' && count > 0 ? <GraphScreen /> : note ? <Page note={note} /> : sealed ? <Sealed key={sealed.id} note={sealed} /> : <Home />}
      {picture !== null && <PictureView key={picture} id={picture} />}
      {locking && (
        <div className="overlay" onMouseDown={() => useNotes.getState().lockNote(null)} onKeyDown={(event) => event.key === 'Escape' && useNotes.getState().lockNote(null)}>
          <div className="dialog note-locking" role="dialog" aria-label={`Lock ${locking.title}`} onMouseDown={(event) => event.stopPropagation()}>
            <Sealed note={locking} locking />
          </div>
        </div>
      )}
    </div>
  )
}

/** A picture from a note, full size over everything else. A click or Escape closes it. */
function PictureView({ id }: { id: number }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    const close = () => useNotes.getState().viewPicture(null)
    imageUrl(id).then(
      (found) => current && setUrl(found),
      (error) => (close(), fail(error))
    )
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      current = false
      window.removeEventListener('keydown', onKey, true)
    }
  }, [id])
  return (
    <div className="overlay picture-view" role="dialog" aria-label="Picture" onMouseDown={() => useNotes.getState().viewPicture(null)}>
      {url && <img src={url} alt="" />}
    </div>
  )
}

/**
 * Asks the system to confirm who is there: in place of a locked note that is still closed, or, with
 * `locking`, before a note is locked for the first time since VoxBase started.
 */
function Sealed({ note, locking = false }: { note: NoteMeta; locking?: boolean }) {
  const method = useNotes((s) => s.method)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)

  const unlock = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || (method === 'password' && !password)) return
    setBusy(true)
    setProblem(null)
    const wrong = await useNotes.getState().unlock(method === 'password' ? password : undefined)
    // Once the notes are open this screen is gone; it only carries on after a refusal.
    if (wrong === null) return
    setPassword('')
    setProblem(wrong)
    setBusy(false)
    requestAnimationFrame(() => field.current?.focus())
  }

  return (
    <form className="empty note-sealed" onSubmit={(event) => void unlock(event)}>
      <Icon className="empty-art" name="lock" size={30} strokeWidth={1.4} />
      <h2>{locking ? `Lock ${note.title}` : `${note.title} is locked`}</h2>
      {method === 'password' && (
        <>
          <p>{locking ? 'Enter the password you sign in to this computer with. The note is encrypted and will need it to open from now on.' : 'Enter the password you sign in to this computer with. It opens every locked note until you lock them again.'}</p>
          <label className="field">
            <span className="label">Password</span>
            <input ref={field} className="input" type="password" autoFocus autoComplete="off" value={password} disabled={busy} aria-invalid={problem !== null} aria-describedby="note-sealed-problem" onChange={(event) => setPassword(event.target.value)} />
          </label>
        </>
      )}
      {method === 'prompt' && <p>{locking ? "Your computer will ask you to confirm it's you. The note is encrypted and will need that to open from now on." : "Your computer will ask you to confirm it's you. That opens every locked note until you lock them again."}</p>}
      {method === null && <p>VoxBase can't check the system password on this computer, so this note stays closed here.</p>}
      {problem && (
        <p id="note-sealed-problem" className="note-sealed-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="empty-actions">
        {locking && (
          <button type="button" className="btn btn-ghost" onClick={() => useNotes.getState().lockNote(null)}>
            Cancel
          </button>
        )}
        {method !== null && (
          <button type="submit" className="btn btn-primary" disabled={busy || (method === 'password' && !password)}>
            {busy ? 'Checking…' : locking ? 'Lock note' : 'Unlock notes'}
          </button>
        )}
      </div>
    </form>
  )
}

function GraphScreen() {
  const count = useNotes((s) => s.notes.length)
  return (
    <>
      <div className="bar">
        <div className="bar-title">
          Graph <small>{count} {count === 1 ? 'note' : 'notes'}</small>
        </div>
        <div className="bar-spacer" />
        <span className="hint">Drag to move, scroll to zoom, click a note to open it</span>
      </div>
      <Graph />
    </>
  )
}

function Home() {
  const notes = useNotes((s) => s.notes)
  const unlocked = useNotes((s) => s.unlocked)
  const store = useNotes.getState()
  const recent = [...notes].sort((a, b) => b.updated - a.updated).slice(0, 12)
  if (notes.length === 0) {
    return (
      <div className="empty">
        <Icon className="empty-art" name="note" size={30} strokeWidth={1.4} />
        <h2>Write your first note</h2>
        <p>Notes are Markdown. Link one to another with [[its title]] and tag it with #words.</p>
        <div className="empty-actions">
          <button className="btn btn-primary" onClick={() => void store.create()}>
            Create a note
          </button>
          <button className="btn" onClick={() => void store.daily()}>
            Open today's note
          </button>
        </div>
      </div>
    )
  }
  return (
    <>
      <div className="bar">
        <div className="bar-title">Recently edited</div>
        <div className="bar-spacer" />
        <button className="btn btn-sm btn-primary" title="New note (Ctrl N)" onClick={() => void store.create()}>
          <Icon name="plus" size={14} />
          New note
        </button>
      </div>
      <div className="scroll">
        <div className="note-cards">
          {recent.map((note) => (
            <button key={note.id} className="note-card" onClick={() => void store.open(note.id)} onContextMenu={(event) => menuAt(event, noteMenu(note))}>
              <span className="note-card-title">
                {note.locked && <Icon name="lock" size={13} />}
                {note.title}
              </span>
              <span className="note-card-text">{note.locked && !unlocked ? 'Locked' : note.excerpt || 'Empty note'}</span>
              <span className="note-card-foot">
                {note.folder && <span>{note.folder}</span>}
                <span>{ago(note.updated)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </>
  )
}

function Page({ note }: { note: Note }) {
  const mode = useNotes((s) => s.mode)
  const showLinks = useNotes((s) => s.showLinks)
  const dirty = useNotes((s) => s.dirty)
  const canGoBack = useNotes((s) => s.trail.length > 0)
  const notes = useNotes((s) => s.notes)
  const store = useNotes.getState()
  const [title, setTitle] = useState(note.title)

  useEffect(() => setTitle(note.title), [note.id, note.title])

  const saveTitle = async () => {
    const next = title.trim()
    if (!next || next === note.title) return setTitle(note.title)
    // A refused title (taken, or with characters a link can't hold) goes back to what it was.
    if (!(await store.change(note.id, { title: next }))) setTitle(note.title)
  }

  // Issues the text mentions by key.
  const keys = useMentions((s) => s.issueKeys)
  const [issues, setIssues] = useState<LinkInfo[]>([])
  useEffect(() => {
    let current = true
    const pattern = issueKeyPattern(keys)
    const found = pattern ? [...new Set(note.body.match(pattern) ?? [])] : []
    void Promise.all(found.map((key) => describeRef(`issue:${key}`))).then((described) => current && setIssues(described.filter((entry): entry is LinkInfo => entry !== null)))
    return () => {
      current = false
    }
    // Looked up again once typing has been stored, not on every keystroke.
  }, [note.id, note.updated, keys])

  const fileIssue = async () => {
    try {
      const snapshot = await call<{ projects: { id: number }[] }>('issues.snapshot')
      if (snapshot.projects.length === 0) throw new Error('Create a project in Issues first, then try again')
      const issue = await call<{ id: number }>('issues.create', { projectId: snapshot.projects[0].id, title: note.title, description: `From the note [[${note.title}]].` })
      await links.add(`note:${note.id}`, `issue:${issue.id}`)
      void openRef(`issue:${issue.id}`)
    } catch (error) {
      fail(error)
    }
  }

  const linking = backlinks(notes, note.title).filter((other) => other.id !== note.id)
  const known = new Set(notes.map((other) => other.title.toLowerCase()))

  return (
    <div className="split">
      <div className="pane">
        <div className="bar">
          <button className="icon-btn" title="Back to the last note (Alt Left)" disabled={!canGoBack} onClick={store.back}>
            <Icon name="chevronLeft" size={16} />
          </button>
          <div className="bar-title">
            {note.folder && (
              <>
                <small>{note.folder.split('/').join(' / ')}</small>
                <Icon name="chevron" size={12} style={{ color: 'var(--text-faint)' }} />
              </>
            )}
            <span className="note-bar-title">{note.title}</span>
          </div>
          <span className="hint note-saved" aria-live="polite">
            {dirty ? 'Saving…' : `Edited ${ago(note.updated)}`}
          </span>
          <div className="bar-spacer" />
          <div className="segmented" role="group" aria-label="Mode">
            <button className={mode === 'edit' ? 'on' : ''} title="Edit (Ctrl E)" aria-pressed={mode === 'edit'} onClick={() => store.setMode('edit')}>
              <Icon name="edit" size={14} />
            </button>
            <button className={mode === 'read' ? 'on' : ''} title="Read (Ctrl E)" aria-pressed={mode === 'read'} onClick={() => store.setMode('read')}>
              <Icon name="eye" size={14} />
            </button>
          </div>
          <button className={`icon-btn ${note.pinned ? 'on' : ''}`} title={note.pinned ? 'Unpin' : 'Pin'} aria-pressed={note.pinned} onClick={() => void store.change(note.id, { pinned: !note.pinned })}>
            <Icon name="pin" size={15} />
          </button>
          {note.locked && (
            <button className="icon-btn on" title="Lock notes now" onClick={() => void store.lockAll()}>
              <Icon name="lock" size={15} />
            </button>
          )}
          <button className={`icon-btn ${showLinks ? 'on' : ''}`} title={showLinks ? 'Hide links' : 'Show links'} aria-pressed={showLinks} onClick={() => store.setShowLinks(!showLinks)}>
            <Icon name="link" size={15} />
          </button>
          <button className="icon-btn" title="More actions" onClick={(event) => menuAt(event, noteMenu(note).slice(1))}>
            <Icon name="more" size={16} />
          </button>
        </div>
        <div className="scroll">
          <div className="note-page">
            <input
              className="note-title"
              aria-label="Title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onBlur={() => void saveTitle()}
              onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
            />
            {mode === 'edit' ? (
              <Editor key={note.id} noteId={note.id} initial={note.body} />
            ) : note.body.trim() ? (
              <Prose className="note-prose" source={note.body} pictures={pictures} onNote={(target) => void store.follow(target)} />
            ) : (
              <p className="note-blank">
                This note is empty.{' '}
                <button className="link-btn" onClick={() => store.setMode('edit')}>
                  Start writing
                </button>
              </p>
            )}
          </div>
        </div>
      </div>

      {showLinks && (
        <aside className="pane note-side">
          <div className="scroll note-links">
            <div className="nav-heading">Linked from {linking.length || ''}</div>
            {linking.length === 0 && <div className="nav-note">No other note links here yet.</div>}
            {linking.map((other) => (
              <button key={other.id} className="note-hit" onClick={() => void store.open(other.id)}>
                <span className="note-hit-title">{other.title}</span>
                <span className="note-hit-snippet">{other.excerpt}</span>
              </button>
            ))}
            <div className="nav-heading">Links to {note.links.length || ''}</div>
            {note.links.length === 0 && <div className="nav-note">Type [[ in the note to link to another.</div>}
            {note.links.map((target) => (
              <button key={target} className="nav-item" title={known.has(target.toLowerCase()) ? undefined : 'Not written yet. Opening it creates it.'} onClick={() => void store.follow(target)}>
                <Icon name={known.has(target.toLowerCase()) ? 'note' : 'plus'} size={14} />
                <span className={`nav-label ${known.has(target.toLowerCase()) ? '' : 'note-missing'}`}>{target}</span>
              </button>
            ))}
            {issues.length > 0 && <div className="nav-heading">Issues mentioned</div>}
            {issues.map((issue) => (
              <RefRow key={issue.ref} info={issue} />
            ))}
            <Linked of={`note:${note.id}`} />
            <button className="ref-add" onClick={() => void fileIssue()}>
              <Icon name="issues" size={14} />
              Create an issue from this note
            </button>
            {note.tags.length > 0 && <div className="nav-heading">Tags</div>}
            <div className="note-tags">
              {note.tags.map((tag) => (
                <button key={tag} className="chip-tag" onClick={() => store.setTag(tag)}>
                  #{tag}
                </button>
              ))}
            </div>
          </div>
        </aside>
      )}
    </div>
  )
}
