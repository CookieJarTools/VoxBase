import { useEffect, useMemo, useRef } from 'react'
import { Icon } from '../../shell/Icon'
import { BulkBar } from './BulkBar'
import { Board } from './Board'
import { CycleSummary } from './CycleSummary'
import { Detail } from './Detail'
import { Composer, CycleDialog, ProjectDialog } from './Dialogs'
import { DisplayMenu } from './DisplayMenu'
import { FilterChips, pickFilter } from './Filters'
import { Insights } from './Insights'
import { List } from './List'
import { cycleName, shortDate } from './meta'
import { Peek } from './Peek'
import { Picker } from './Picker'
import { ProjectPage } from './ProjectPage'
import { Roadmap } from './Roadmap'
import { baseOf, groupsOf, projectOf, useIssues, type Layout } from './store'
import { TemplatesDialog } from './Templates'

export function View() {
  const loaded = useIssues((s) => s.loaded)
  const projects = useIssues((s) => s.projects)
  const issues = useIssues((s) => s.issues)
  const open = useIssues((s) => s.open)
  const roadmap = useIssues((s) => s.scope.kind === 'roadmap')

  useEffect(() => void useIssues.getState().load(), [])
  // Repeating issues and cycle rollover happen as the date changes, so look again when the window comes back.
  useEffect(() => {
    let last = Date.now()
    const refresh = () => {
      if (Date.now() - last < 10 * 60_000) return
      last = Date.now()
      void useIssues.getState().load()
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])

  const issue = issues.find((entry) => entry.id === open)
  return (
    <div className="view issues">
      {!loaded ? null : projects.length === 0 ? <Welcome /> : issue ? <Detail issue={issue} /> : roadmap ? <Roadmap /> : <Browse />}
      <Composer />
      <ProjectDialog />
      <CycleDialog />
      <TemplatesDialog />
      <Picker />
    </div>
  )
}

function Welcome() {
  return (
    <div className="empty">
      <Icon className="empty-art" name="issues" size={30} strokeWidth={1.4} />
      <h2>Start with a project</h2>
      <p>Issues live in projects. Each project numbers its own issues, has its own statuses and can run in cycles.</p>
      <div className="empty-actions">
        <button className="btn btn-primary" onClick={() => useIssues.getState().setProjectDialog({ project: null })}>
          Create a project
        </button>
      </div>
    </div>
  )
}

const LAYOUTS: { id: Layout; label: string; icon: 'list' | 'board' | 'chart' }[] = [
  { id: 'list', label: 'Show as a list', icon: 'list' },
  { id: 'board', label: 'Show as a board', icon: 'board' },
  { id: 'insights', label: 'Show insights', icon: 'chart' }
]

function Browse() {
  const state = useIssues()
  const { scope, layout, display, query, conditions, issues, projects, cycles, views, statuses, labels, milestones, relations, tab, favourites } = state
  const base = baseOf(state)
  // A board needs columns, so it falls back to statuses when the list isn't grouped.
  const groups = useMemo(
    () =>
      groupsOf({
        ...state,
        // Insights count what was finished too, whatever the list is hiding.
        display: layout === 'board' ? { ...display, groupBy: display.groupBy === 'none' ? 'status' : display.groupBy, showEmpty: true } : layout === 'insights' ? { ...display, showClosed: true } : display
      }),
    [issues, scope, display, layout, query, conditions, views, statuses, labels, cycles, milestones, relations, projects]
  )
  const shown = useMemo(() => [...new Map(groups.flatMap((entry) => entry.issues).map((issue) => [issue.id, issue])).values()], [groups])
  const search = useRef<HTMLInputElement>(null)

  const cycle = base.kind === 'cycle' ? cycles.find((entry) => entry.id === base.id) : undefined
  const projectId = projectOf(state)
  const project = projects.find((entry) => entry.id === projectId)
  const view = scope.kind === 'view' ? views.find((entry) => entry.id === scope.id) : undefined
  const title = view ? view.name : base.kind === 'all' ? 'All issues' : base.kind === 'active' ? 'Active' : base.kind === 'backlog' ? 'Backlog' : base.kind === 'archive' ? 'Archive' : (project?.name ?? '')
  const filtering = !!query.trim() || conditions.length > 0
  const overview = scope.kind === 'project' && tab === 'overview' && project
  const target = scope.kind === 'project' || scope.kind === 'cycle' || scope.kind === 'view' ? `${scope.kind}:${scope.id}` : null
  const pinned = target !== null && favourites.includes(target)
  const peeked = state.peek === null ? undefined : shown.find((issue) => issue.id === state.peek)

  return (
    <>
      <div className="bar">
        <div className="bar-title">
          {view ? <Icon name="layers" size={14} /> : project && <span className="nav-dot" style={{ ['--dot' as string]: project.color }} />}
          {title}
          {cycle && !view && (
            <small>
              {cycleName(cycle)} · {shortDate(cycle.starts)} – {shortDate(cycle.ends)}
            </small>
          )}
          {!overview && <small>{shown.length}</small>}
        </div>
        {target && (
          <button className={`icon-btn ${pinned ? 'on' : ''}`} title={pinned ? 'Remove from favourites' : 'Add to favourites'} aria-pressed={pinned} onClick={() => void state.toggleFavourite(target)}>
            <Icon name="star" size={14} filled={pinned} />
          </button>
        )}
        {scope.kind === 'project' && (
          <div className="segmented" role="tablist" aria-label="Project">
            <button role="tab" aria-selected={tab === 'issues'} className={tab === 'issues' ? 'on' : ''} onClick={() => state.setTab('issues')}>
              Issues
            </button>
            <button role="tab" aria-selected={tab === 'overview'} className={tab === 'overview' ? 'on' : ''} onClick={() => state.setTab('overview')}>
              Overview
            </button>
          </div>
        )}
        <div className="bar-spacer" />
        {!overview && (
          <>
            <label className="search issue-search">
              <Icon name="search" size={14} />
              <input ref={search} data-issue-search aria-label="Search issues" placeholder="Search issues" value={query} onChange={(event) => state.setQuery(event.target.value)} onKeyDown={(event) => event.key === 'Escape' && (state.setQuery(''), event.currentTarget.blur())} />
            </label>
            <button className={`icon-btn ${conditions.length ? 'on' : ''}`} title="Filter (F)" data-issue-filter onClick={pickFilter}>
              <Icon name="filter" size={15} />
            </button>
            <DisplayMenu />
            <div className="segmented" role="group" aria-label="Layout">
              {LAYOUTS.map((entry) => (
                <button key={entry.id} className={layout === entry.id ? 'on' : ''} title={entry.label} aria-pressed={layout === entry.id} onClick={() => state.setLayout(entry.id)}>
                  <Icon name={entry.icon} size={14} />
                </button>
              ))}
            </div>
          </>
        )}
        {base.kind !== 'archive' && (
          <button className="btn btn-sm btn-primary" title="New issue (C)" onClick={() => state.compose()}>
            <Icon name="plus" size={14} />
            New issue
          </button>
        )}
      </div>

      {overview ? (
        <ProjectPage project={project} />
      ) : (
        <>
          <FilterChips />
          {cycle && layout !== 'insights' && <CycleSummary cycle={cycle} />}
          <div className="issue-body">
            {layout === 'insights' ? (
              <Insights issues={shown} />
            ) : shown.length === 0 && layout === 'list' ? (
              <div className="empty">
                <Icon className="empty-art" name={filtering ? 'search' : base.kind === 'archive' ? 'archive' : 'issues'} size={30} strokeWidth={1.4} />
                <h2>{filtering ? 'No issues match' : base.kind === 'archive' ? 'Nothing is archived' : 'No issues here yet'}</h2>
                <p>
                  {filtering
                    ? 'Try other words, or clear the filters to see everything in this view.'
                    : base.kind === 'archive'
                      ? 'Issues you archive are kept here, out of every other list, and can be restored.'
                      : !display.showClosed && (base.kind === 'all' || base.kind === 'project' || base.kind === 'cycle')
                        ? 'Open issues show here. Done and cancelled ones are hidden; the display options can show them.'
                        : 'Issues you create show here.'}
                </p>
                <div className="empty-actions">
                  {filtering ? (
                    <button className="btn" onClick={state.clearFilters}>
                      Clear filters
                    </button>
                  ) : (
                    base.kind !== 'archive' && (
                      <button className="btn btn-primary" onClick={() => state.compose()}>
                        Create an issue
                      </button>
                    )
                  )}
                </div>
              </div>
            ) : layout === 'list' ? (
              <List groups={groups} />
            ) : (
              <Board groups={groups} />
            )}
            {peeked && layout !== 'insights' && <Peek issue={peeked} />}
          </div>
          <BulkBar />
        </>
      )}
    </>
  )
}
