import { Icon } from '../../shell/Icon'
import { archiveIssues, bulk, deleteIssues, sameProject } from './List'
import { useIssues } from './store'

/** Shows while issues are ticked: what can be done to all of them at once. */
export function BulkBar() {
  const selected = useIssues((s) => s.selected)
  const all = useIssues((s) => s.issues)
  if (selected.length === 0) return null
  const issues = all.filter((issue) => selected.includes(issue.id))
  if (issues.length === 0) return null
  const archived = issues.every((issue) => issue.archived !== null)
  const clear = () => useIssues.getState().select([])

  return (
    <div className="bulk-bar" role="toolbar" aria-label={`${issues.length} issues selected`}>
      <span className="bulk-count">
        {issues.length} selected
        <button className="icon-btn" title="Clear the selection (Esc)" onClick={clear}>
          <Icon name="close" size={13} />
        </button>
      </span>
      {archived ? (
        <button className="btn btn-sm" onClick={() => archiveIssues(issues, false)}>
          <Icon name="undo" size={14} />
          Restore
        </button>
      ) : (
        <>
          <button className="btn btn-sm" title="Set status (S)" onClick={(event) => bulk.status(event, issues)}>
            <Icon name="issues" size={14} />
            Status
          </button>
          <button className="btn btn-sm" title="Set priority (P)" onClick={(event) => bulk.priority(event, issues)}>
            <Icon name="flag" size={14} />
            Priority
          </button>
          <button className="btn btn-sm" title="Add or remove labels (L)" onClick={(event) => bulk.labels(event, issues)}>
            <Icon name="tag" size={14} />
            Labels
          </button>
          <button className="btn btn-sm" disabled={!sameProject(issues)} title={sameProject(issues) ? 'Add to a cycle' : 'A cycle belongs to one project, and these issues are in several'} onClick={(event) => bulk.cycle(event, issues)}>
            <Icon name="cycle" size={14} />
            Cycle
          </button>
          <button className="btn btn-sm" title="Move to another project" onClick={(event) => bulk.project(event, issues)}>
            <Icon name="folder" size={14} />
            Project
          </button>
          <button className="btn btn-sm" title="Archive (E)" onClick={() => archiveIssues(issues, true)}>
            <Icon name="archive" size={14} />
            Archive
          </button>
        </>
      )}
      <button className="btn btn-sm btn-danger" title="Delete (Del)" onClick={() => void deleteIssues(issues)}>
        <Icon name="trash" size={14} />
        Delete
      </button>
    </div>
  )
}
