import { Icon } from '../../shell/Icon'
import { confirm, menuAt, prompt } from '../../shell/store'
import type { Cycle, Label, Project } from './api'
import { cycleName, cycleState, isOpen, SWATCHES } from './meta'
import { pickColour } from './Picker'
import { useIssues, type Scope } from './store'

const same = (a: Scope, b: Scope) => a.kind === b.kind && ('id' in a ? a.id : 0) === ('id' in b ? b.id : 0)

export function Nav() {
  const scope = useIssues((s) => s.scope)
  const setScope = useIssues((s) => s.setScope)
  const projects = useIssues((s) => s.projects)
  const cycles = useIssues((s) => s.cycles)
  const labels = useIssues((s) => s.labels)
  const issues = useIssues((s) => s.issues)
  const filters = useIssues((s) => s.filters)
  const store = useIssues.getState()

  const open = issues.filter((issue) => isOpen(issue.status))
  const active = open.filter((issue) => issue.status !== 'backlog').length
  // The project in view, whether it is open itself or one of its cycles is.
  const viewedCycle = scope.kind === 'cycle' ? cycles.find((cycle) => cycle.id === scope.id) : undefined
  const viewedProject = scope.kind === 'project' ? scope.id : viewedCycle?.projectId

  const link = (target: Scope, label: string, icon: React.ReactNode, count?: number) => (
    <button className={`nav-item ${same(scope, target) ? 'active' : ''}`} onClick={() => setScope(target)}>
      {icon}
      <span className="nav-label">{label}</span>
      <span className="nav-count">{count || ''}</span>
    </button>
  )

  const projectMenu = (project: Project) => [
    { label: 'New issue', icon: 'plus' as const, run: () => store.compose({ projectId: project.id, cycleId: null }) },
    { label: 'New cycle', icon: 'cycle' as const, run: () => store.setCycleDialog({ projectId: project.id, cycle: null }) },
    { label: 'Edit project', icon: 'edit' as const, run: () => store.setProjectDialog({ project }) },
    'divider' as const,
    {
      label: 'Delete project',
      icon: 'trash' as const,
      danger: true,
      run: async () => {
        const count = issues.filter((issue) => issue.projectId === project.id).length
        const ok = await confirm({
          title: `Delete ${project.name}?`,
          message: count ? `This also deletes its ${count} ${count === 1 ? 'issue' : 'issues'} and its cycles. It can't be undone.` : "It has no issues. This can't be undone.",
          confirm: 'Delete project',
          danger: true
        })
        if (ok) void store.deleteProject(project.id)
      }
    }
  ]

  const cycleMenu = (cycle: Cycle) => [
    { label: 'Edit cycle', icon: 'edit' as const, run: () => store.setCycleDialog({ projectId: cycle.projectId, cycle }) },
    {
      label: 'Delete cycle',
      icon: 'trash' as const,
      danger: true,
      run: async () => {
        const ok = await confirm({
          title: `Delete ${cycleName(cycle)}?`,
          message: 'Its issues are kept and no longer belong to a cycle.',
          confirm: 'Delete cycle',
          danger: true
        })
        if (ok) void store.deleteCycle(cycle.id)
      }
    }
  ]

  const labelMenu = (label: Label) => [
    {
      label: 'Rename label',
      icon: 'edit' as const,
      run: async () => {
        const name = await prompt({ title: 'Rename label', label: 'Name', value: label.name, confirm: 'Rename label' })
        if (name) void store.saveLabel({ ...label, name })
      }
    },
    { label: 'Change colour', icon: 'tag' as const, run: () => pickColour(null, label.color, (color) => void store.saveLabel({ ...label, color })) },
    'divider' as const,
    {
      label: 'Delete label',
      icon: 'trash' as const,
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

  return (
    <>
      {link({ kind: 'all' }, 'All issues', <Icon name="layers" size={16} />, open.length)}
      {link({ kind: 'active' }, 'Active', <Icon name="play" size={16} />, active)}
      {link({ kind: 'backlog' }, 'Backlog', <Icon name="archive" size={16} />, open.length - active)}

      <div className="nav-heading">
        Projects
        <button className="icon-btn" title="New project" onClick={() => store.setProjectDialog({ project: null })}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      {projects.map((project) => (
        <div key={project.id}>
          <button
            className={`nav-item ${scope.kind === 'project' && scope.id === project.id ? 'active' : ''}`}
            onClick={() => setScope({ kind: 'project', id: project.id })}
            onContextMenu={(event) => menuAt(event, projectMenu(project))}
          >
            <span className="nav-dot" style={{ ['--dot' as string]: project.color }} />
            <span className="nav-label">{project.name}</span>
            <span className="nav-count">{open.filter((issue) => issue.projectId === project.id).length || ''}</span>
          </button>
          {viewedProject === project.id &&
            cycles
              .filter((cycle) => cycle.projectId === project.id && (cycleState(cycle) !== 'past' || cycle.id === viewedCycle?.id))
              .map((cycle) => (
                <button
                  key={cycle.id}
                  className={`nav-item nav-nested ${scope.kind === 'cycle' && scope.id === cycle.id ? 'active' : ''}`}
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
      {labels.map((label) => (
        <button
          key={label.id}
          className={`nav-item ${filters.labels.includes(label.id) ? 'active' : ''}`}
          title={filters.labels.includes(label.id) ? 'Stop filtering by this label' : 'Filter by this label'}
          aria-pressed={filters.labels.includes(label.id)}
          onClick={() => store.toggleFilter('labels', label.id)}
          onContextMenu={(event) => menuAt(event, labelMenu(label))}
        >
          <span className="nav-dot nav-dot-round" style={{ ['--dot' as string]: label.color }} />
          <span className="nav-label">{label.name}</span>
        </button>
      ))}
      {labels.length === 0 && <div className="nav-note">No labels yet</div>}
    </>
  )
}
