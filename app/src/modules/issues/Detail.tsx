import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ago } from '../../lib/format'
import { call } from '../../lib/backend'
import { Icon } from '../../shell/Icon'
import { Linked, Mentions } from '../../shell/Linked'
import { links, openRef } from '../../shell/links'
import { Prose } from '../../shell/Prose'
import { fail, menuAt, type MenuEntry } from '../../shell/store'
import { api, type Activity, type Comment, type Detail as DetailData, type Issue, type Relation, type StatusDef } from './api'
import { progress } from './display'
import { isBlocked } from './conditions'
import { archiveIssues, deleteIssue, issueMenu, RELATE, relateIssue } from './List'
import { IssueStatus, LabelChips, useStatusName } from './marks'
import { cycleName, isOpen, PriorityIcon, priorityLabel, shortDate, statusName } from './meta'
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
  const parent = useIssues((s) => (issue.parentId === null ? undefined : s.issues.find((entry) => entry.id === issue.parentId)))
  const statuses = useIssues((s) => s.statuses)
  const pinned = useIssues((s) => s.favourites.includes(`issue:${issue.id}`))
  const [title, setTitle] = useState(issue.title)
  const [detail, setDetail] = useState<DetailData | null>(null)
  const [comment, setComment] = useState('')

  useEffect(() => setTitle(issue.title), [issue.id, issue.title])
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
            {parent && (
              <>
                <button className="issue-crumb" title={`Open the parent issue, ${parent.title}`} onClick={() => store.openIssue(parent.id)}>
                  {parent.key}
                </button>
                <Icon name="chevron" size={12} style={{ color: 'var(--text-faint)' }} />
              </>
            )}
            {issue.key}
          </div>
          <div className="bar-spacer" />
          <button className={`icon-btn ${pinned ? 'on' : ''}`} title={pinned ? 'Remove from favourites' : 'Add to favourites'} aria-pressed={pinned} onClick={() => void store.toggleFavourite(`issue:${issue.id}`)}>
            <Icon name="star" size={15} filled={pinned} />
          </button>
          <button className="icon-btn" title="More actions" onClick={(event) => menuAt(event, issueMenu(issue).slice(1))}>
            <Icon name="more" size={16} />
          </button>
        </div>
        {issue.archived !== null && (
          <div className="banner issue-archived">
            <Icon name="archive" size={14} />
            <span>Archived {ago(issue.archived)}. It is kept out of every list but the archive.</span>
            <button className="btn btn-sm" onClick={() => archiveIssues([issue], false)}>
              Restore issue
            </button>
          </div>
        )}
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
            <Description issue={issue} />
            <SubIssues issue={issue} />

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
                      <span>{describe(item.entry, statuses, issue.projectId)}</span>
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
          <Properties issue={issue} />
          <Relations issue={issue} />
          <Extras issue={issue} />
        </div>
      </aside>
    </div>
  )
}

/** The description: Markdown to read, a text field while it is being changed. */
export function Description({ issue }: { issue: Issue }) {
  const [description, setDescription] = useState(issue.description)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    setDescription(issue.description)
    setEditing(false)
  }, [issue.id])
  const save = () => {
    setEditing(false)
    if (description !== issue.description) void useIssues.getState().patch(issue.id, { description })
  }
  return editing ? (
    <GrowingText
      className="issue-page-description"
      aria-label="Description"
      autoFocus
      placeholder="Describe the issue. Markdown works."
      value={description}
      onChange={setDescription}
      onBlur={save}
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
  )
}

/** The issues underneath this one, with how many are done. */
function SubIssues({ issue }: { issue: Issue }) {
  const all = useIssues((s) => s.issues)
  const store = useIssues.getState()
  const subs = all.filter((other) => other.parentId === issue.id).sort((a, b) => a.sort - b.sort)
  const add = () => store.compose({ projectId: issue.projectId, parentId: issue.id, cycleId: issue.cycleId, milestoneId: issue.milestoneId })
  if (subs.length === 0) {
    return (
      <button className="ref-add issue-subs-add" onClick={add}>
        <Icon name="plus" size={14} />
        Add a sub-issue
      </button>
    )
  }
  const done = progress(subs)
  return (
    <section className="issue-subs" aria-label="Sub-issues">
      <header>
        <span>Sub-issues</span>
        <span className="issue-group-count">
          {done.done}/{done.total}
        </span>
        <span className="issue-subs-bar" aria-hidden>
          <span style={{ width: `${done.total ? (done.done / done.total) * 100 : 0}%` }} />
        </span>
        <button className="icon-btn" title="Add a sub-issue" onClick={add}>
          <Icon name="plus" size={14} />
        </button>
      </header>
      {subs.map((sub) => (
        <div key={sub.id} className={`issue-sub ${isOpen(sub) ? '' : 'closed'}`} role="button" tabIndex={0} data-issue={sub.id} onClick={() => store.openIssue(sub.id)} onKeyDown={(event) => event.key === 'Enter' && store.openIssue(sub.id)} onContextMenu={(event) => menuAt(event, issueMenu(sub))}>
          <button
            className="issue-cell"
            title="Set status"
            onClick={(event) => {
              event.stopPropagation()
              edit.status(event, sub)
            }}
          >
            <IssueStatus issue={sub} />
          </button>
          <span className="issue-key">{sub.key}</span>
          <span className="issue-title">{sub.title}</span>
          <PriorityIcon priority={sub.priority} />
        </div>
      ))}
    </section>
  )
}

/** Everything about an issue that is set from a list: its status, priority, labels and where it belongs. */
export function Properties({ issue }: { issue: Issue }) {
  const store = useIssues.getState()
  const project = useIssues((s) => s.projects.find((entry) => entry.id === issue.projectId))
  const cycle = useIssues((s) => (issue.cycleId === null ? undefined : s.cycles.find((entry) => entry.id === issue.cycleId)))
  const milestone = useIssues((s) => (issue.milestoneId === null ? undefined : s.milestones.find((entry) => entry.id === issue.milestoneId)))
  const parent = useIssues((s) => (issue.parentId === null ? undefined : s.issues.find((entry) => entry.id === issue.parentId)))
  const status = useStatusName(issue)
  return (
    <>
      <Property label="Status">
        <button className="prop-btn" onClick={(event) => edit.status(event, issue)}>
          <IssueStatus issue={issue} />
          {status}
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
          <LabelChips ids={issue.labels} />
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
      <Property label="Milestone">
        <button className="prop-btn" onClick={(event) => edit.milestone(event, issue)}>
          <Icon name="flag" size={14} />
          {milestone ? milestone.name : <span className="prop-empty">No milestone</span>}
        </button>
      </Property>
      <Property label="Parent">
        <button className="prop-btn" onClick={(event) => edit.parent(event, issue)}>
          <Icon name="layers" size={14} />
          {parent ? <span className="prop-clip">{parent.key} {parent.title}</span> : <span className="prop-empty">No parent</span>}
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
    </>
  )
}

const RELATION_GROUPS: { label: string; match(relation: Relation, id: number): number | null }[] = [
  { label: 'Blocked by', match: (relation, id) => (relation.kind === 'blocks' && relation.otherId === id ? relation.issueId : null) },
  { label: 'Blocking', match: (relation, id) => (relation.kind === 'blocks' && relation.issueId === id ? relation.otherId : null) },
  { label: 'Related to', match: (relation, id) => (relation.kind !== 'related' ? null : relation.issueId === id ? relation.otherId : relation.otherId === id ? relation.issueId : null) },
  { label: 'Duplicate of', match: (relation, id) => (relation.kind === 'duplicate' && relation.issueId === id ? relation.otherId : null) },
  { label: 'Duplicated by', match: (relation, id) => (relation.kind === 'duplicate' && relation.otherId === id ? relation.issueId : null) }
]

/** How this issue stands to others: what holds it up, what it holds up, and what repeats it. */
export function Relations({ issue }: { issue: Issue }) {
  const relations = useIssues((s) => s.relations)
  const issues = useIssues((s) => s.issues)
  const blocked = isOpen(issue) && isBlocked(issue, { issues, relations })
  const store = useIssues.getState()
  const add = (event: React.MouseEvent) => {
    const from = event.currentTarget
    menuAt(
      event,
      RELATE.map((choice): MenuEntry => ({ label: choice.label, icon: choice.kind === 'blocks' ? 'blocked' : choice.kind === 'related' ? 'link' : 'copy', run: () => relateIssue(from, issue, choice) }))
    )
  }
  return (
    <div className="prop-relations">
      {blocked && (
        <div className="issue-blocked">
          <Icon name="blocked" size={12} />
          Blocked until what holds it up is closed
        </div>
      )}
      {RELATION_GROUPS.map((entry) => {
        const rows = relations.flatMap((relation) => {
          const other = issues.find((candidate) => candidate.id === entry.match(relation, issue.id))
          return other ? [{ relation, other }] : []
        })
        if (rows.length === 0) return null
        return (
          <div key={entry.label} className="prop-relation">
            <span className="prop-label">{entry.label}</span>
            {rows.map(({ relation, other }) => (
              <span key={relation.id} className={`relation-row ${isOpen(other) ? '' : 'closed'}`}>
                <button className="prop-btn" title={other.title} onClick={() => store.openIssue(other.id)}>
                  <IssueStatus issue={other} />
                  <span className="issue-key">{other.key}</span>
                  <span className="prop-clip">{other.title}</span>
                </button>
                <button className="icon-btn" title="Remove this relation" onClick={() => void store.unrelate(relation.id)}>
                  <Icon name="close" size={12} />
                </button>
              </span>
            ))}
          </div>
        )
      })}
      <button className="ref-add" onClick={add}>
        <Icon name="link" size={14} />
        Relate to another issue
      </button>
    </div>
  )
}

/** Dates, links to the other modules, and the way out. */
function Extras({ issue }: { issue: Issue }) {
  const writeNote = async () => {
    try {
      const note = await call<{ id: number }>('notes.create', { title: `${issue.key} ${issue.title}`.replace(/[\[\]|#]/g, ' ').trim(), folder: 'Issues', body: `Notes on ${issue.key}.\n\n` })
      await links.add(`issue:${issue.id}`, `note:${note.id}`)
      void openRef(`note:${note.id}`)
    } catch (error) {
      fail(error)
    }
  }
  return (
    <>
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
      <div className="prop-ends">
        {issue.archived === null ? (
          <button className="btn btn-ghost btn-sm" onClick={() => archiveIssues([issue], true)}>
            <Icon name="archive" size={14} />
            Archive issue
          </button>
        ) : (
          <button className="btn btn-ghost btn-sm" onClick={() => archiveIssues([issue], false)}>
            <Icon name="undo" size={14} />
            Restore issue
          </button>
        )}
        <button className="btn btn-ghost btn-sm prop-delete" onClick={() => void deleteIssue(issue)}>
          <Icon name="trash" size={14} />
          Delete issue
        </button>
      </div>
    </>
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
function describe(entry: Activity, statuses: StatusDef[], projectId: number): string {
  const { field, old, new: next } = entry
  switch (field) {
    case 'status':
      return `Status changed from ${statusName(statuses, projectId, old ?? '')} to ${statusName(statuses, projectId, next ?? '')}`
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
    case 'archived':
      return 'Archived'
    case 'restored':
      return 'Restored from the archive'
    case 'auto_closed':
      return `Closed automatically after ${next} days without a change`
    default:
      return `Changed ${field}`
  }
}
