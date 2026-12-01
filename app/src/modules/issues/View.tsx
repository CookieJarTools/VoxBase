import { useEffect, useMemo, useRef } from 'react'
import { Icon } from '../../shell/Icon'
import { Board } from './Board'
import { Detail } from './Detail'
import { Composer, CycleDialog, ProjectDialog } from './Dialogs'
import { List } from './List'
import { cycleName, PRIORITIES, PriorityIcon, shortDate } from './meta'
import { Picker } from './Picker'
import { useIssues, visibleIssues } from './store'

export function View() {
  const loaded = useIssues((s) => s.loaded)
  const projects = useIssues((s) => s.projects)
  const issues = useIssues((s) => s.issues)
  const open = useIssues((s) => s.open)

  useEffect(() => void useIssues.getState().load(), [])

  const issue = issues.find((entry) => entry.id === open)
  return (
    <div className="view issues">
      {!loaded ? null : projects.length === 0 ? <Welcome /> : issue ? <Detail issue={issue} /> : <Browse />}
      <Composer />
      <ProjectDialog />
      <CycleDialog />
      <Picker />
    </div>
  )
}

function Welcome() {
  return (
    <div className="empty">
      <Icon className="empty-art" name="issues" size={30} strokeWidth={1.4} />
      <h2>Start with a project</h2>
      <p>Issues live in projects. Each project numbers its own issues and can run in cycles.</p>
      <div className="empty-actions">
        <button className="btn btn-primary" onClick={() => useIssues.getState().setProjectDialog({ project: null })}>
          Create a project
        </button>
      </div>
    </div>
  )
}

function Browse() {
  const state = useIssues()
  const { scope, layout, showClosed, query, filters, issues, projects, cycles, labels } = state
  const shown = useMemo(() => visibleIssues({ issues, scope, showClosed, query, filters }), [issues, scope, showClosed, query, filters])
  const search = useRef<HTMLInputElement>(null)

  const cycle = scope.kind === 'cycle' ? cycles.find((entry) => entry.id === scope.id) : undefined
  const project = projects.find((entry) => entry.id === (scope.kind === 'project' ? scope.id : cycle?.projectId))
  const title = scope.kind === 'all' ? 'All issues' : scope.kind === 'active' ? 'Active' : scope.kind === 'backlog' ? 'Backlog' : (project?.name ?? '')
  const filtering = !!query.trim() || filters.priorities.length > 0 || filters.labels.length > 0
  // Closed issues only have somewhere to show in the views that aren't about one status.
  const closable = scope.kind !== 'active' && scope.kind !== 'backlog'

  const pickFilter = (event: React.MouseEvent) => {
    const rect = event.currentTarget.getBoundingClientRect()
    state.setPicker({
      x: rect.left,
      y: rect.bottom + 4,
      placeholder: 'Filter by priority',
      options: PRIORITIES.map((priority) => ({ id: priority.id, label: priority.label, icon: <PriorityIcon priority={priority.id} /> })),
      selected: filters.priorities,
      multi: true,
      onPick: (id) => useIssues.getState().toggleFilter('priorities', id as number)
    })
  }

  return (
    <>
      <div className="bar">
        <div className="bar-title">
          {project && <span className="nav-dot" style={{ ['--dot' as string]: project.color }} />}
          {title}
          {cycle && (
            <small>
              {cycleName(cycle)} · {shortDate(cycle.starts)} – {shortDate(cycle.ends)}
            </small>
          )}
          <small>{shown.length}</small>
        </div>
        <div className="bar-spacer" />
        <label className="search issue-search">
          <Icon name="search" size={14} />
          <input ref={search} data-issue-search aria-label="Search issues" placeholder="Search issues" value={query} onChange={(event) => state.setQuery(event.target.value)} onKeyDown={(event) => event.key === 'Escape' && (state.setQuery(''), event.currentTarget.blur())} />
        </label>
        <button className={`icon-btn ${filters.priorities.length ? 'on' : ''}`} title="Filter by priority" onClick={pickFilter}>
          <Icon name="filter" size={15} />
        </button>
        {closable && (
          <button className={`icon-btn ${showClosed ? 'on' : ''}`} title={showClosed ? 'Hide done and cancelled issues' : 'Show done and cancelled issues'} aria-pressed={showClosed} onClick={() => state.setShowClosed(!showClosed)}>
            <Icon name="check" size={15} />
          </button>
        )}
        <div className="segmented" role="group" aria-label="Layout">
          <button className={layout === 'list' ? 'on' : ''} title="Show as a list" aria-pressed={layout === 'list'} onClick={() => state.setLayout('list')}>
            <Icon name="list" size={14} />
          </button>
          <button className={layout === 'board' ? 'on' : ''} title="Show as a board" aria-pressed={layout === 'board'} onClick={() => state.setLayout('board')}>
            <Icon name="board" size={14} />
          </button>
        </div>
        <button className="btn btn-sm btn-primary" title="New issue (C)" onClick={() => state.compose()}>
          <Icon name="plus" size={14} />
          New issue
        </button>
      </div>

      {(filters.priorities.length > 0 || filters.labels.length > 0) && (
        <div className="issue-filters">
          {filters.priorities.map((id) => (
            <button key={`p${id}`} className="chip-btn" title="Remove this filter" onClick={() => state.toggleFilter('priorities', id)}>
              <PriorityIcon priority={id} />
              {PRIORITIES[id].label}
              <Icon name="close" size={11} />
            </button>
          ))}
          {filters.labels.map((id) => {
            const label = labels.find((entry) => entry.id === id)
            return (
              label && (
                <button key={`l${id}`} className="chip-btn" title="Remove this filter" onClick={() => state.toggleFilter('labels', id)}>
                  <span className="nav-dot nav-dot-round" style={{ ['--dot' as string]: label.color }} />
                  {label.name}
                  <Icon name="close" size={11} />
                </button>
              )
            )
          })}
          <button className="btn btn-ghost btn-sm" onClick={state.clearFilters}>
            Clear filters
          </button>
        </div>
      )}

      {shown.length === 0 && layout === 'list' ? (
        <div className="empty">
          <Icon className="empty-art" name={filtering ? 'search' : 'issues'} size={30} strokeWidth={1.4} />
          <h2>{filtering ? 'No issues match' : 'No issues here yet'}</h2>
          <p>{filtering ? 'Try other words, or clear the filters to see everything in this view.' : closable && !showClosed ? 'Open issues show here. Done and cancelled ones are hidden.' : 'Issues you create show here.'}</p>
          <div className="empty-actions">
            {filtering ? (
              <button className="btn" onClick={state.clearFilters}>
                Clear filters
              </button>
            ) : (
              <button className="btn btn-primary" onClick={() => state.compose()}>
                Create an issue
              </button>
            )}
          </div>
        </div>
      ) : layout === 'list' ? (
        <List issues={shown} />
      ) : (
        <Board issues={shown} />
      )}
    </>
  )
}
