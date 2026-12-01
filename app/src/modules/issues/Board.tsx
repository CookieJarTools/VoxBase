import { useState, type DragEvent, type MouseEvent } from 'react'
import { Icon } from '../../shell/Icon'
import { menuAt, toast } from '../../shell/store'
import type { Group, Prop } from './display'
import { issueMenu, seedFor } from './List'
import { GroupMark, IssueStatus, LabelChips } from './marks'
import { isOpen, PriorityIcon, shortDate, today } from './meta'
import { edit } from './Picker'
import { useIssues } from './store'

/** A column per group. Dragging a card to another column makes the change that puts it there. */
export function Board({ groups }: { groups: Group[] }) {
  const props = useIssues((s) => s.display.props)
  const selected = useIssues((s) => s.selected)
  const focused = useIssues((s) => s.focused)
  const [dragging, setDragging] = useState<number | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const has = (prop: Prop) => props.includes(prop)

  const drop = (column: Group) => (event: DragEvent) => {
    event.preventDefault()
    setOver(null)
    const store = useIssues.getState()
    // Dragging one of several ticked cards moves them all.
    const moving = dragging !== null && store.selected.includes(dragging) ? store.selected : dragging === null ? [] : [dragging]
    setDragging(null)
    let refused = 0
    for (const id of moving) {
      const issue = store.issues.find((entry) => entry.id === id)
      if (!issue || column.issues.some((entry) => entry.id === id)) continue
      const change = column.place(issue)
      if (change) {
        void store.patch(id, change).then(() => {
          if (change.projectId !== undefined) void useIssues.getState().load()
        })
      }
      if (!change) refused += 1
    }
    if (refused > 0) toast('info', refused === 1 ? `That issue can't go in ${column.label}: it belongs to another project.` : `${refused} issues can't go in ${column.label}: they belong to another project.`)
  }

  return (
    <div className="board">
      {groups.map((column) => (
        <section
          key={column.key}
          className={`board-column ${over === column.key ? 'over' : ''}`}
          onDragOver={(event) => {
            if (dragging === null) return
            event.preventDefault()
            setOver(column.key)
          }}
          onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node) && setOver(null)}
          onDrop={drop(column)}
        >
          <header className="issue-group">
            <GroupMark mark={column.mark} />
            <span className="issue-group-name">{column.label}</span>
            <span className="issue-group-count">{column.issues.length}</span>
            <button className="icon-btn" title={`New issue in ${column.label}`} onClick={() => useIssues.getState().compose(seedFor(column))}>
              <Icon name="plus" size={14} />
            </button>
          </header>
          <div className="board-cards">
            {column.issues.map((issue) => {
              const overdue = issue.due !== null && issue.due < today() && isOpen(issue)
              const click = (event: MouseEvent) => {
                const store = useIssues.getState()
                if (event.ctrlKey || event.metaKey || event.shiftKey || store.selected.length > 0) store.toggleSelected(issue.id)
                else store.openIssue(issue.id)
              }
              return (
                <article
                  key={issue.id}
                  data-issue={issue.id}
                  className={`board-card ${dragging === issue.id ? 'dragging' : ''} ${selected.includes(issue.id) ? 'selected' : ''} ${focused === issue.id ? 'focused' : ''}`}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move'
                    setDragging(issue.id)
                  }}
                  onDragEnd={() => (setDragging(null), setOver(null))}
                  onMouseEnter={() => useIssues.getState().focus(issue.id)}
                  onClick={click}
                  onContextMenu={(event) => menuAt(event, issueMenu(issue))}
                >
                  <div className="board-card-top">
                    {has('status') && <IssueStatus issue={issue} size={13} />}
                    {has('key') && <span className="issue-key">{issue.key}</span>}
                    <span className="board-card-gap" />
                    {has('estimate') && issue.estimate !== null && <span className="issue-estimate">{issue.estimate}</span>}
                    {has('priority') && (
                      <button className="issue-cell" title="Set priority" onClick={(event) => edit.priority(event, issue)}>
                        <PriorityIcon priority={issue.priority} />
                      </button>
                    )}
                  </div>
                  <div className="board-card-title">{issue.title}</div>
                  {((has('labels') && issue.labels.length > 0) || (has('due') && issue.due)) && (
                    <div className="issue-tags">
                      {has('labels') && <LabelChips ids={issue.labels} />}
                      {has('due') && issue.due && (
                        <span className={`issue-due ${overdue ? 'overdue' : ''}`}>
                          <Icon name="calendar" size={12} />
                          {shortDate(issue.due)}
                        </span>
                      )}
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}
