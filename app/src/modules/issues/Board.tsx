import { useMemo, useState, type DragEvent } from 'react'
import { Icon } from '../../shell/Icon'
import { menuAt } from '../../shell/store'
import type { Issue, Status } from './api'
import { groupByStatus, issueMenu } from './List'
import { PriorityIcon, StatusIcon } from './meta'
import { edit } from './Picker'
import { useIssues } from './store'

/** A column per status. Dragging a card to another column changes its status. */
export function Board({ issues }: { issues: Issue[] }) {
  const showClosed = useIssues((s) => s.showClosed)
  const scope = useIssues((s) => s.scope.kind)
  const labels = useIssues((s) => s.labels)
  const [dragging, setDragging] = useState<number | null>(null)
  const [over, setOver] = useState<Status | null>(null)

  const columns = useMemo(() => {
    const groups = groupByStatus(issues)
    // The scoped views only ever hold some statuses; show just those columns.
    if (scope === 'active') return groups.filter((group) => ['todo', 'in_progress', 'in_review'].includes(group.status))
    if (scope === 'backlog') return groups.filter((group) => group.status === 'backlog')
    return showClosed ? groups : groups.filter((group) => group.status !== 'done' && group.status !== 'cancelled')
  }, [issues, scope, showClosed])

  const drop = (status: Status) => (event: DragEvent) => {
    event.preventDefault()
    setOver(null)
    const issue = issues.find((entry) => entry.id === dragging)
    setDragging(null)
    if (issue && issue.status !== status) void useIssues.getState().patch(issue.id, { status })
  }

  return (
    <div className="board">
      {columns.map((column) => (
        <section
          key={column.status}
          className={`board-column ${over === column.status ? 'over' : ''}`}
          onDragOver={(event) => {
            if (dragging === null) return
            event.preventDefault()
            setOver(column.status)
          }}
          onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node) && setOver(null)}
          onDrop={drop(column.status)}
        >
          <header className="issue-group">
            <StatusIcon status={column.status} />
            <span>{column.label}</span>
            <span className="issue-group-count">{column.issues.length}</span>
            <button className="icon-btn" title={`New issue in ${column.label}`} onClick={() => useIssues.getState().compose({ status: column.status })}>
              <Icon name="plus" size={14} />
            </button>
          </header>
          <div className="board-cards">
            {column.issues.map((issue) => (
              <article
                key={issue.id}
                data-issue={issue.id}
                className={`board-card ${dragging === issue.id ? 'dragging' : ''}`}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move'
                  setDragging(issue.id)
                }}
                onDragEnd={() => (setDragging(null), setOver(null))}
                onClick={() => useIssues.getState().openIssue(issue.id)}
                onContextMenu={(event) => menuAt(event, issueMenu(issue))}
              >
                <div className="board-card-top">
                  <span className="issue-key">{issue.key}</span>
                  <button className="issue-cell" title="Set priority" onClick={(event) => edit.priority(event, issue)}>
                    <PriorityIcon priority={issue.priority} />
                  </button>
                </div>
                <div className="board-card-title">{issue.title}</div>
                {issue.labels.length > 0 && (
                  <div className="issue-tags">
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
                  </div>
                )}
              </article>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
