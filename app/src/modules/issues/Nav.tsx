import { Icon } from '../../shell/Icon'
import { confirm, menuAt, prompt, type MenuEntry } from '../../shell/store'
import type { Cycle, Label, Project, SavedView } from './api'
import { IssueStatus } from './marks'
import { cycleName, cycleState, isOpen, SWATCHES } from './meta'
import { pickColour } from './Picker'
import { useIssues, type Scope } from './store'

const same = (a: Scope, b: Scope) => a.kind === b.kind && ('id' in a ? a.id : 0) === ('id' in b ? b.id : 0)

export function Nav() {
  const scope = useIssues((s) => s.scope)
  const viewing = useIssues((s) => s.open === null)
  const setScope = useIssues((s) => s.setScope)
  const projects = useIssues((s) => s.projects)
  const cycles = useIssues((s) => s.cycles)
  const labels = useIssues((s) => s.labels)
  const issues = useIssues((s) => s.issues)
  const views = useIssues((s) => s.views)
  const favourites = useIssues((s) => s.favourites)
  const conditions = useIssues((s) => s.conditions)
  const templates = useIssues((s) => s.templates.length)
  const store = useIssues.getState()

  const live = issues.filter((issue) => issue.archived === null)
  const open = live.filter((issue) => isOpen(issue))
  const active = open.filter((issue) => issue.statusKind !== 'backlog').length
  const archived = issues.length - live.length
  // The project in view, whether it is open itself or one of its cycles is.
  const viewedCycle = scope.kind === 'cycle' ? cycles.find((cycle) => cycle.id === scope.id) : undefined
  const viewedProject = scope.kind === 'project' ? scope.id : viewedCycle?.projectId
  const filteredLabels = conditions.find((condition) => condition.field === 'label' && !condition.not)?.values ?? []

  const link = (target: Scope, label: string, icon: React.ReactNode, count?: number | string, menu?: () => MenuEntry[]) => (
    <button key={`${target.kind}:${'id' in target ? target.id : ''}`} className={`nav-item ${viewing && same(scope, target) ? 'active' : ''}`} onClick={() => setScope(target)} onContextMenu={menu && ((event) => menuAt(event, menu()))}>
      {icon}
      <span className="nav-label">{label}</span>
      <span className="nav-count">{count || ''}</span>
    </button>
  )

  const pin = (target: string): MenuEntry => {
    const on = favourites.includes(target)
    return { label: on ? 'Remove from favourites' : 'Add to favourites', icon: 'star', run: () => void store.toggleFavourite(target) }
  }

  const projectMenu = (project: Project): MenuEntry[] => [
    { label: 'New issue', icon: 'plus', run: () => store.compose({ projectId: project.id, cycleId: null }) },
    { label: 'New cycle', icon: 'cycle', run: () => store.setCycleDialog({ projectId: project.id, cycle: null }) },
    { label: 'Open the overview', icon: 'info', run: () => (setScope({ kind: 'project', id: project.id }), store.setTab('overview')) },
    { label: 'Edit name and colour', icon: 'edit', run: () => store.setProjectDialog({ project }) },
    pin(`project:${project.id}`),
    'divider',
    {
      label: 'Delete project',
      icon: 'trash',
      danger: true,
      run: async () => {
        const count = issues.filter((issue) => issue.projectId === project.id).length
        const ok = await confirm({
          title: `Delete ${project.name}?`,
          message: count ? `This also deletes its ${count} ${count === 1 ? 'issue' : 'issues'}, cycles and milestones. It can't be undone.` : "It has no issues. This can't be undone.",
          confirm: 'Delete project',
          danger: true
        })
        if (ok) void store.deleteProject(project.id)
      }
    }
  ]

  const cycleMenu = (cycle: Cycle): MenuEntry[] => [
    { label: 'Edit cycle', icon: 'edit', run: () => store.setCycleDialog({ projectId: cycle.projectId, cycle }) },
    pin(`cycle:${cycle.id}`),
    {
      label: 'Delete cycle',
      icon: 'trash',
      danger: true,
      run: async () => {
        const ok = await confirm({ title: `Delete ${cycleName(cycle)}?`, message: 'Its issues are kept and no longer belong to a cycle.', confirm: 'Delete cycle', danger: true })
        if (ok) void store.deleteCycle(cycle.id)
      }
    }
  ]

  const viewMenu = (view: SavedView): MenuEntry[] => [
    {
      label: 'Rename view',
      icon: 'edit',
      run: async () => {
        const name = await prompt({ title: 'Rename view', label: 'Name', value: view.name, confirm: 'Rename view' })
        if (name) void store.renameView(view.id, name)
      }
    },
    pin(`view:${view.id}`),
    'divider',
    {
      label: 'Delete view',
      icon: 'trash',
      danger: true,
      run: async () => {
        const ok = await confirm({ title: `Delete the view ${view.name}?`, message: 'Only the saved filters go. The issues it showed are untouched.', confirm: 'Delete view', danger: true })
        if (ok) void store.deleteView(view.id)
      }
    }
  ]

  const labelMenu = (label: Label): MenuEntry[] => [
    {
      label: 'Rename label',
      icon: 'edit',
      run: async () => {
        const name = await prompt({ title: 'Rename label', label: 'Name', value: label.name, confirm: 'Rename label' })
        if (name) void store.saveLabel({ ...label, name })
      }
    },
    { label: 'Change colour', icon: 'tag', run: () => pickColour(null, label.color, (color) => void store.saveLabel({ ...label, color })) },
    'divider',
    {
      label: 'Delete label',
      icon: 'trash',
      danger: true,
      run: async () => {
        const ok = await confirm({ title: `Delete the label ${label.name}?`, message: 'It comes off every issue that has it.', confirm: 'Delete label', danger: true })
        if (ok) void store.deleteLabel(label.id)
      }
    }
  ]

  const newLabel = async () => {
    const name = await prompt({ title: 'New label', label: 'Name', placeholder: 'bug', confirm: 'Create label' })
    if (name) void store.createLabel(name, SWATCHES[labels.length % SWATCHES.length])
  }

  /** A pinned thing, drawn as what it is. Pins whose target has gone are skipped. */
  const favourite = (target: string) => {
    const [kind, raw] = target.split(':')
    const id = Number(raw)
    const unpin = (): MenuEntry[] => [{ label: 'Remove from favourites', icon: 'star', run: () => void store.toggleFavourite(target) }]
    if (kind === 'issue') {
      const issue = issues.find((entry) => entry.id === id)
      return (
        issue && (
          <button key={target} className={`nav-item ${useIssues.getState().open === id ? 'active' : ''}`} title={issue.title} onClick={() => store.openIssue(id)} onContextMenu={(event) => menuAt(event, unpin())}>
            <IssueStatus issue={issue} />
            <span className="nav-label">
              {issue.key} {issue.title}
            </span>
          </button>
        )
      )
    }
    if (kind === 'project') {
      const project = projects.find((entry) => entry.id === id)
      return project && link({ kind: 'project', id }, project.name, <span className="nav-dot" style={{ ['--dot' as string]: project.color }} />, undefined, unpin)
    }
    if (kind === 'cycle') {
      const cycle = cycles.find((entry) => entry.id === id)
      const project = projects.find((entry) => entry.id === cycle?.projectId)
      return cycle && link({ kind: 'cycle', id }, `${project?.key ?? ''} ${cycleName(cycle)}`.trim(), <Icon name="cycle" size={16} />, cycleState(cycle) === 'current' ? 'Now' : undefined, unpin)
    }
    const view = views.find((entry) => entry.id === id)
    return view && link({ kind: 'view', id }, view.name, <Icon name="layers" size={16} />, undefined, unpin)
  }
  const pinned = favourites.map(favourite).filter(Boolean)

  return (
    <>
      {link({ kind: 'all' }, 'All issues', <Icon name="layers" size={16} />, open.length)}
      {link({ kind: 'active' }, 'Active', <Icon name="play" size={16} />, active)}
      {link({ kind: 'backlog' }, 'Backlog', <Icon name="inbox" size={16} />, open.length - active)}
      {link({ kind: 'roadmap' }, 'Roadmap', <Icon name="roadmap" size={16} />)}

      {pinned.length > 0 && (
        <>
          <div className="nav-heading">Favourites</div>
          {pinned}
        </>
      )}

      {views.length > 0 && (
        <>
          <div className="nav-heading">Views</div>
          {views.map((view) => link({ kind: 'view', id: view.id }, view.name, <Icon name="layers" size={16} />, undefined, () => viewMenu(view)))}
        </>
      )}

      <div className="nav-heading">
        Projects
        <button className="icon-btn" title="New project" onClick={() => store.setProjectDialog({ project: null })}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      {projects.map((project) => (
        <div key={project.id}>
          {link({ kind: 'project', id: project.id }, project.name, <span className="nav-dot" style={{ ['--dot' as string]: project.color }} />, open.filter((issue) => issue.projectId === project.id).length, () => projectMenu(project))}
          {viewedProject === project.id &&
            cycles
              .filter((cycle) => cycle.projectId === project.id && (cycleState(cycle) !== 'past' || cycle.id === viewedCycle?.id))
              .map((cycle) => (
                <button
                  key={cycle.id}
                  className={`nav-item nav-nested ${viewing && scope.kind === 'cycle' && scope.id === cycle.id ? 'active' : ''}`}
                  onClick={() => setScope({ kind: 'cycle', id: cycle.id })}
                  onContextMenu={(event) => menuAt(event, cycleMenu(cycle))}
                >
                  <Icon name="cycle" size={14} />
                  <span className="nav-label">{cycleName(cycle)}</span>
                  {cycleState(cycle) === 'current' && <span className="nav-count">Now</span>}
                </button>
              ))}
        </div>
      ))}
      {projects.length === 0 && <div className="nav-note">No projects yet</div>}

      <div className="nav-heading">
        Labels
        <button className="icon-btn" title="New label" onClick={() => void newLabel()}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      {labels.map((label) => {
        const on = filteredLabels.includes(label.id)
        return (
          <button key={label.id} className={`nav-item ${on ? 'active' : ''}`} title={on ? 'Stop filtering by this label' : 'Filter by this label'} aria-pressed={on} onClick={() => store.toggleCondition('label', label.id)} onContextMenu={(event) => menuAt(event, labelMenu(label))}>
            <span className="nav-dot nav-dot-round" style={{ ['--dot' as string]: label.color }} />
            <span className="nav-label">{label.name}</span>
          </button>
        )
      })}
      {labels.length === 0 && <div className="nav-note">No labels yet</div>}

      <div className="nav-foot">
        <button className="nav-item" onClick={() => store.setTemplatesOpen(true)}>
          <Icon name="template" size={16} />
          <span className="nav-label">Templates</span>
          <span className="nav-count">{templates || ''}</span>
        </button>
        {link({ kind: 'archive' }, 'Archive', <Icon name="archive" size={16} />, archived)}
      </div>
    </>
  )
}
