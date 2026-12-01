import { useMemo, type MouseEvent } from 'react'
import { Icon } from '../../shell/Icon'
import { actionsFor } from '../../shell/links'
import { confirm, menuAt, type MenuEntry } from '../../shell/store'
import type { Issue, Status } from './api'
import { cycleName, PriorityIcon, shortDate, STATUSES, StatusIcon, today } from './meta'
import { edit } from './Picker'
import { byPriority, useIssues } from './store'

export async function deleteIssue(issue: Issue) {
  const ok = await confirm({ title: `Delete ${issue.key}?`, message: `“${issue.title}” and its comments are deleted. This can't be undone.`, confirm: 'Delete issue', danger: true })
  if (ok) void useIssues.getState().remove(issue.id)
}

export function issueMenu(issue: Issue): MenuEntry[] {
  // A menu item has nothing to anchor a picker to, so it opens beside the row.
  const row = () => document.querySelector(`[data-issue="${issue.id}"]`)
  return [
    { label: 'Open', icon: 'arrowRight', run: () => useIssues.getState().openIssue(issue.id) },
    { label: 'Set status', icon: 'issues', run: () => edit.status(row(), issue) },
    { label: 'Set priority', icon: 'flag', run: () => edit.priority(row(), issue) },
    { label: 'Add labels', icon: 'tag', run: () => edit.labels(row(), issue) },
    { label: 'Add to cycle', icon: 'cycle', run: () => edit.cycle(row(), issue) },
    { label: 'Move to project', icon: 'folder', run: () => edit.project(row(), issue) },
    { label: 'Copy issue key', icon: 'copy', run: () => void navigator.clipboard?.writeText(issue.key) },
    // What the other modules can do with an issue: start a branch for it, and so on.
    ...actionsFor(`issue:${issue.id}`),
    'divider',
    { label: 'Delete issue', icon: 'trash', danger: true, run: () => void deleteIssue(issue) }
  ]
}

/** Issues grouped by status, in workflow order, each group sorted by priority. */
export function groupByStatus(issues: Issue[]): { status: Status; label: string; issues: Issue[] }[] {
  return STATUSES.map((status) => ({
    status: status.id,
    label: status.label,
    issues: issues.filter((issue) => issue.status === status.id).sort(byPriority)
  }))
}

export function List({ issues }: { issues: Issue[] }) {
  const groups = useMemo(() => groupByStatus(issues).filter((group) => group.issues.length > 0), [issues])
  return (
    <div className="scroll issue-list" role="list">
      {groups.map((group) => (
        <section key={group.status}>
          <header className="issue-group">
            <StatusIcon status={group.status} />
            <span>{group.label}</span>
            <span className="issue-group-count">{group.issues.length}</span>
            <button className="icon-btn" title={`New issue in ${group.label}`} onClick={() => useIssues.getState().compose({ status: group.status })}>
              <Icon name="plus" size={14} />
            </button>
          </header>
          {group.issues.map((issue) => (
            <Row key={issue.id} issue={issue} />
          ))}
        </section>
      ))}
    </div>
  )
}

function Row({ issue }: { issue: Issue }) {
  const focused = useIssues((s) => s.focused === issue.id)
  const labels = useIssues((s) => s.labels)
  const cycle = useIssues((s) => (issue.cycleId === null ? undefined : s.cycles.find((entry) => entry.id === issue.cycleId)))
  const store = useIssues.getState()
  const overdue = issue.due !== null && issue.due < today() && issue.status !== 'done' && issue.status !== 'cancelled'
  const stop = (run: (event: MouseEvent) => void) => (event: MouseEvent) => {
    event.stopPropagation()
    run(event)
  }
  return (
    <div
      role="listitem"
      tabIndex={-1}
      data-issue={issue.id}
      className={`issue-row ${focused ? 'focused' : ''}`}
      onClick={() => store.openIssue(issue.id)}
      onMouseEnter={() => store.focus(issue.id)}
      onContextMenu={(event) => menuAt(event, issueMenu(issue))}
    >
      <button className="issue-cell" title="Set priority" onClick={stop((event) => edit.priority(event, issue))}>
        <PriorityIcon priority={issue.priority} />
      </button>
      <span className="issue-key">{issue.key}</span>
      <button className="issue-cell" title="Set status" onClick={stop((event) => edit.status(event, issue))}>
        <StatusIcon status={issue.status} />
      </button>
      <span className="issue-title">{issue.title}</span>
      <span className="issue-tags">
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
        {cycle && (
          <span className="issue-label">
            <Icon name="cycle" size={12} />
            {cycleName(cycle)}
          </span>
        )}
      </span>
      {issue.due && (
        <span className={`issue-due ${overdue ? 'overdue' : ''}`} title={overdue ? 'Overdue' : 'Due'}>
          <Icon name="calendar" size={12} />
          {shortDate(issue.due)}
        </span>
      )}
      <span className="issue-date">{new Date(issue.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
    </div>
  )
}
