import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ago } from '../../lib/format'
import { call } from '../../lib/backend'
import { Icon } from '../../shell/Icon'
import { Linked, Mentions } from '../../shell/Linked'
import { links, openRef } from '../../shell/links'
import { Prose } from '../../shell/Prose'
import { fail, menuAt } from '../../shell/store'
import { api, type Activity, type Comment, type Detail as DetailData, type Issue } from './api'
import { deleteIssue, issueMenu } from './List'
import { cycleName, PriorityIcon, priorityLabel, shortDate, statusLabel, StatusIcon } from './meta'
import { edit } from './Picker'
import { useIssues } from './store'

/** A textarea that is as tall as its text. */
export function GrowingText({ value, onChange, className, ...rest }: { value: string; onChange(value: string): void } & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'>) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const area = ref.current
    if (!area) return
    area.style.height = 'auto'
    area.style.height = `${area.scrollHeight}px`
  }, [value])
  return <textarea ref={ref} rows={1} className={className} value={value} onChange={(event) => onChange(event.target.value)} {...rest} />
}

export function Detail({ issue }: { issue: Issue }) {
  const store = useIssues.getState()
  const project = useIssues((s) => s.projects.find((entry) => entry.id === issue.projectId))
  const cycle = useIssues((s) => (issue.cycleId === null ? undefined : s.cycles.find((entry) => entry.id === issue.cycleId)))
  const labels = useIssues((s) => s.labels)
  const [title, setTitle] = useState(issue.title)
  const [description, setDescription] = useState(issue.description)
  const [editing, setEditing] = useState(false)
  const [detail, setDetail] = useState<DetailData | null>(null)
  const [comment, setComment] = useState('')

  useEffect(() => setTitle(issue.title), [issue.id, issue.title])
  useEffect(() => {
    setDescription(issue.description)
    setEditing(false)
  }, [issue.id])
  // The history grows whenever a property changes, so it is read again after each save.
  useEffect(() => {
    let current = true
    api
      .detail(issue.id)
      .then((loaded) => current && setDetail(loaded))
      .catch(fail)
    return () => {
      current = false
    }
  }, [issue.id, issue.updated])

  const saveTitle = () => {
    const next = title.trim()
    if (!next) return setTitle(issue.title)
    if (next !== issue.title) void store.patch(issue.id, { title: next })
  }
  const saveDescription = () => {
    setEditing(false)
    if (description !== issue.description) void store.patch(issue.id, { description })
  }
  const send = async () => {
    const body = comment.trim()
    if (!body) return
    try {
      const added = await api.addComment(issue.id, body)
      setComment('')
      setDetail((current) => current && { ...current, comments: [...current.comments, added] })
    } catch (error) {
      fail(error)
    }
  }
  const removeComment = async (id: number) => {
    try {
      await api.deleteComment(id)
      setDetail((current) => current && { ...current, comments: current.comments.filter((entry) => entry.id !== id) })
    } catch (error) {
      fail(error)
    }
  }

  const writeNote = async () => {
    try {
      const note = await call<{ id: number }>('notes.create', { title: `${issue.key} ${issue.title}`.replace(/[\[\]|#]/g, ' ').trim(), folder: 'Issues', body: `Notes on ${issue.key}.\n\n` })
      await links.add(`issue:${issue.id}`, `note:${note.id}`)
      void openRef(`note:${note.id}`)
    } catch (error) {
      fail(error)
    }
  }

  const timeline = detail
    ? [...detail.activity.map((entry) => ({ kind: 'activity' as const, entry })), ...detail.comments.map((entry) => ({ kind: 'comment' as const, entry }))].sort(
        (a, b) => a.entry.created - b.entry.created
      )
    : []

  return (
    <div className="split">
      <div className="pane">
        <div className="bar">
          <button className="icon-btn" title="Back to the list (Esc)" onClick={() => store.openIssue(null)}>
            <Icon name="chevronLeft" size={16} />
          </button>
          <div className="bar-title">
            <small>{project?.name}</small>
            <Icon name="chevron" size={12} style={{ color: 'var(--text-faint)' }} />
            {issue.key}
          </div>
          <div className="bar-spacer" />
          <button className="icon-btn" title="More actions" onClick={(event) => menuAt(event, issueMenu(issue).slice(1))}>
            <Icon name="more" size={16} />
          </button>
        </div>
        <div className="scroll">
          <div className="issue-page">
            <GrowingText
              className="issue-page-title"
              aria-label="Title"
              value={title}
              onChange={setTitle}
              onBlur={saveTitle}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.currentTarget.blur()
                }
              }}
            />
            {editing ? (
              <GrowingText
                className="issue-page-description"
                aria-label="Description"
                autoFocus
                placeholder="Describe the issue. Markdown works."
                value={description}
                onChange={setDescription}
                onBlur={saveDescription}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
                    event.stopPropagation()
                    event.currentTarget.blur()
                  }
                }}
              />
            ) : (
              <div className="issue-page-prose" tabIndex={0} role="button" aria-label="Edit description" onClick={() => setEditing(true)} onKeyDown={(event) => event.key === 'Enter' && setEditing(true)}>
                {description.trim() ? <Prose source={description} /> : <span className="issue-page-placeholder">Add a description…</span>}
              </div>
            )}

            <div className="issue-activity">
              <div className="issue-activity-title">Activity</div>
              <div className="timeline">
                <div className="timeline-entry">
                  <Icon name="plus" size={13} />
                  <span>Created</span>
                  <time>{ago(issue.created)}</time>
                </div>
                {timeline.map((item) =>
                  item.kind === 'activity' ? (
                    <div key={`a${item.entry.id}`} className="timeline-entry">
                      <Icon name="edit" size={13} />
                      <span>{describe(item.entry)}</span>
                      <time>{ago(item.entry.created)}</time>
                    </div>
                  ) : (
                    <CommentCard key={`c${item.entry.id}`} comment={item.entry} onDelete={() => void removeComment(item.entry.id)} />
                  )
                )}
              </div>
              <div className="comment-box">
                <GrowingText
                  aria-label="Comment"
                  placeholder="Leave a comment…"
                  value={comment}
                  onChange={setComment}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void send()
                  }}
                />
                <button className="btn btn-sm" disabled={!comment.trim()} title="Ctrl Enter" onClick={() => void send()}>
                  Comment
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <aside className="pane issue-side">
        <div className="bar">
          <div className="bar-title">
            <small>Properties</small>
          </div>
        </div>
        <div className="scroll issue-props">
          <Property label="Status">
            <button className="prop-btn" onClick={(event) => edit.status(event, issue)}>
              <StatusIcon status={issue.status} />
              {statusLabel(issue.status)}
            </button>
          </Property>
          <Property label="Priority">
            <button className="prop-btn" onClick={(event) => edit.priority(event, issue)}>
              <PriorityIcon priority={issue.priority} />
              {priorityLabel(issue.priority)}
            </button>
          </Property>
          <Property label="Labels">
            <button className="prop-btn prop-wrap" onClick={(event) => edit.labels(event, issue)}>
              {issue.labels.length === 0 && <span className="prop-empty">Add labels</span>}
              {issue.labels.map((id) => {
                const label = labels.find((entry) => entry.id === id)
                return (
                  label && (
                    <span key={id} className="issue-label">
                      <span className="nav-dot nav-dot-round" style={{ ['--dot' as string]: label.color }} />
                      {label.name}
                    </span>
                  )
                )
              })}
            </button>
          </Property>
          <Property label="Project">
            <button className="prop-btn" onClick={(event) => edit.project(event, issue)}>
              <span className="nav-dot" style={{ ['--dot' as string]: project?.color }} />
              {project?.name}
            </button>
          </Property>
          <Property label="Cycle">
            <button className="prop-btn" onClick={(event) => edit.cycle(event, issue)}>
              <Icon name="cycle" size={14} />
              {cycle ? cycleName(cycle) : <span className="prop-empty">No cycle</span>}
            </button>
          </Property>
          <Property label="Due date">
            <input className="prop-input" type="date" aria-label="Due date" value={issue.due ?? ''} onChange={(event) => void store.patch(issue.id, { due: event.target.value || null })} />
          </Property>
          <Property label="Estimate">
            <input
              className="prop-input"
              type="number"
              min={0}
              aria-label="Estimate in points"
              placeholder="Points"
              value={issue.estimate ?? ''}
              onChange={(event) => void store.patch(issue.id, { estimate: event.target.value === '' ? null : Math.max(0, Math.round(Number(event.target.value))) })}
            />
          </Property>
          <div className="prop-meta">
            <span>Created {ago(issue.created)}</span>
            <span>Updated {ago(issue.updated)}</span>
            {issue.completed && <span>Closed {ago(issue.completed)}</span>}
          </div>
          <div className="prop-links">
            <Linked of={`issue:${issue.id}`} />
            <Mentions text={issue.key} refresh={issue.updated} />
            <button className="ref-add" onClick={() => void writeNote()}>
              <Icon name="note" size={14} />
              Write a note about this issue
            </button>
          </div>
          <button className="btn btn-ghost btn-sm prop-delete" onClick={() => void deleteIssue(issue)}>
            <Icon name="trash" size={14} />
            Delete issue
          </button>
        </div>
      </aside>
    </div>
  )
}

function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="prop">
      <span className="prop-label">{label}</span>
      {children}
    </div>
  )
}

function CommentCard({ comment, onDelete }: { comment: Comment; onDelete(): void }) {
  return (
    <div className="comment">
      <div className="comment-head">
        <span>You</span>
        <time>{ago(comment.created)}</time>
        <button className="icon-btn" title="Delete comment" onClick={onDelete}>
          <Icon name="trash" size={13} />
        </button>
      </div>
      <Prose source={comment.body} />
    </div>
  )
}

/** One line of history in plain words. */
function describe(entry: Activity): string {
  const { field, old, new: next } = entry
  switch (field) {
    case 'status':
      return `Status changed from ${statusLabel(old ?? '')} to ${statusLabel(next ?? '')}`
    case 'priority':
      return `Priority changed from ${priorityLabel(Number(old))} to ${priorityLabel(Number(next))}`
    case 'title':
      return `Renamed from “${old}”`
    case 'due':
      return next ? `Due date set to ${shortDate(next)}` : 'Due date removed'
    case 'cycle':
      return next ? (old ? 'Moved to another cycle' : 'Added to a cycle') : 'Removed from its cycle'
    case 'project':
      return `Moved from another project, where it was ${old}`
    default:
      return `Changed ${field}`
  }
}
