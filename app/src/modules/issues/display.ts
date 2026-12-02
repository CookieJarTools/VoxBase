import type { Issue, IssuePatch, Kind } from './api'
import type { Context } from './conditions'
import { cycleName, kindRank, PRIORITIES, statusesOf } from './meta'

export type GroupBy = 'status' | 'priority' | 'project' | 'cycle' | 'label' | 'milestone' | 'parent' | 'none'
export type OrderBy = 'priority' | 'manual' | 'updated' | 'created' | 'due' | 'title' | 'estimate'
export type Prop = 'key' | 'status' | 'priority' | 'labels' | 'project' | 'cycle' | 'milestone' | 'due' | 'estimate' | 'subIssues' | 'created' | 'updated'

/** How a view lays its issues out. */
export interface Display {
  groupBy: GroupBy
  orderBy: OrderBy
  /** Groups with nothing in them still show, so there is somewhere to drop an issue. */
  showEmpty: boolean
  /** Done and cancelled issues show too. */
  showClosed: boolean
  /** Sub-issues show as rows of their own. */
  showSubIssues: boolean
  props: Prop[]
}

export const GROUPS: { id: GroupBy; label: string }[] = [
  { id: 'status', label: 'Status' },
  { id: 'priority', label: 'Priority' },
  { id: 'project', label: 'Project' },
  { id: 'cycle', label: 'Cycle' },
  { id: 'label', label: 'Label' },
  { id: 'milestone', label: 'Milestone' },
  { id: 'parent', label: 'Parent issue' },
  { id: 'none', label: 'No grouping' }
]

export const ORDERS: { id: OrderBy; label: string }[] = [
  { id: 'priority', label: 'Priority' },
  { id: 'manual', label: 'Manual' },
  { id: 'updated', label: 'Last updated' },
  { id: 'created', label: 'Last created' },
  { id: 'due', label: 'Due date' },
  { id: 'estimate', label: 'Estimate' },
  { id: 'title', label: 'Title' }
]

export const PROPS: { id: Prop; label: string }[] = [
  { id: 'key', label: 'ID' },
  { id: 'status', label: 'Status' },
  { id: 'priority', label: 'Priority' },
  { id: 'labels', label: 'Labels' },
  { id: 'project', label: 'Project' },
  { id: 'cycle', label: 'Cycle' },
  { id: 'milestone', label: 'Milestone' },
  { id: 'due', label: 'Due date' },
  { id: 'estimate', label: 'Estimate' },
  { id: 'subIssues', label: 'Sub-issues' },
  { id: 'created', label: 'Created' },
  { id: 'updated', label: 'Updated' }
]

export const DEFAULT_DISPLAY: Display = {
  groupBy: 'status',
  orderBy: 'priority',
  showEmpty: false,
  showClosed: false,
  showSubIssues: true,
  props: ['key', 'status', 'priority', 'labels', 'cycle', 'due', 'subIssues', 'created']
}

/** Reads display options back from storage, filling in whatever is missing or no longer valid. */
export function readDisplay(raw: unknown): Display {
  const saved = (raw ?? {}) as Partial<Display>
  return {
    groupBy: GROUPS.some((group) => group.id === saved.groupBy) ? saved.groupBy! : DEFAULT_DISPLAY.groupBy,
    orderBy: ORDERS.some((order) => order.id === saved.orderBy) ? saved.orderBy! : DEFAULT_DISPLAY.orderBy,
    showEmpty: typeof saved.showEmpty === 'boolean' ? saved.showEmpty : DEFAULT_DISPLAY.showEmpty,
    showClosed: typeof saved.showClosed === 'boolean' ? saved.showClosed : DEFAULT_DISPLAY.showClosed,
    showSubIssues: typeof saved.showSubIssues === 'boolean' ? saved.showSubIssues : DEFAULT_DISPLAY.showSubIssues,
    props: Array.isArray(saved.props) ? PROPS.map((prop) => prop.id).filter((prop) => saved.props!.includes(prop)) : DEFAULT_DISPLAY.props
  }
}

/** Urgent first and no priority last. */
const priorityRank = (issue: Issue) => (issue.priority === 0 ? 5 : issue.priority)

export function compare(orderBy: OrderBy): (a: Issue, b: Issue) => number {
  switch (orderBy) {
    case 'priority':
      return (a, b) => priorityRank(a) - priorityRank(b) || a.sort - b.sort
    case 'manual':
      return (a, b) => a.sort - b.sort
    case 'updated':
      return (a, b) => b.updated - a.updated
    case 'created':
      return (a, b) => b.created - a.created
    case 'due':
      // Soonest first; issues with no date go last.
      return (a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || priorityRank(a) - priorityRank(b)
    case 'estimate':
      return (a, b) => (b.estimate ?? -1) - (a.estimate ?? -1) || a.sort - b.sort
    case 'title':
      return (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true })
  }
}

/** One section of a list, or one column of a board. */
export interface Group {
  /** Unique within the grouping. */
  key: string
  label: string
  /** What draws beside the label: a status circle, a priority glyph, a coloured dot or an icon. */
  mark: { type: 'status'; kind: Kind; progress: number; color: string } | { type: 'priority'; priority: number } | { type: 'dot'; color: string; round?: boolean } | { type: 'icon'; icon: 'cycle' | 'flag' | 'issues' | 'layers' | 'minus' }
  issues: Issue[]
  /** The change that puts an issue in this group, or null when it can't be moved here. */
  place(issue: Issue): IssuePatch | null
}

/**
 * Sorts issues into groups. `project` is the one project the view is about, when there is one: its
 * statuses then show in its own order. Across projects, statuses are matched up by name.
 */
export function group(issues: Issue[], display: Pick<Display, 'groupBy' | 'orderBy' | 'showEmpty'>, context: Context, project: number | null): Group[] {
  const order = compare(display.orderBy)
  const groups = build(issues, display.groupBy, context, project)
  for (const entry of groups) entry.issues.sort(order)
  return display.showEmpty ? groups : groups.filter((entry) => entry.issues.length > 0)
}

function build(issues: Issue[], by: GroupBy, context: Context, project: number | null): Group[] {
  const none = <T>(value: T | null | undefined) => value === null || value === undefined
  switch (by) {
    case 'none':
      return [{ key: 'all', label: 'All issues', mark: { type: 'icon', icon: 'layers' }, issues: [...issues], place: () => null }]

    case 'status': {
      const projects = project === null ? [...new Set([...context.projects.map((entry) => entry.id)])] : [project]
      const groups = new Map<string, Group & { rank: number }>()
      for (const id of projects) {
        const all = statusesOf(context.statuses, id)
        const started = all.filter((status) => status.kind === 'started')
        for (const status of all) {
          const key = status.name.trim().toLowerCase()
          if (groups.has(key)) continue
          const progress = status.kind === 'started' ? (started.indexOf(status) + 1) / (started.length + 1) : status.kind === 'completed' || status.kind === 'cancelled' ? 1 : 0
          groups.set(key, {
            key,
            label: status.name,
            mark: { type: 'status', kind: status.kind, progress, color: status.color },
            issues: [],
            rank: kindRank(status.kind) * 1000 + status.position,
            // An issue takes its own project's status of this name; a project without one takes its first of the kind.
            place: (issue) => {
              const own = statusesOf(context.statuses, issue.projectId)
              const to = own.find((other) => other.name.trim().toLowerCase() === key) ?? own.find((other) => other.kind === status.kind)
              return to && to.key !== issue.status ? { status: to.key } : null
            }
          })
        }
      }
      for (const issue of issues) {
        const status = context.statuses.find((entry) => entry.projectId === issue.projectId && entry.key === issue.status)
        groups.get(status?.name.trim().toLowerCase() ?? '')?.issues.push(issue)
      }
      return [...groups.values()].sort((a, b) => a.rank - b.rank)
    }

    case 'priority':
      return [1, 2, 3, 4, 0].map((priority) => ({
        key: String(priority),
        label: PRIORITIES[priority].label,
        mark: { type: 'priority', priority },
        issues: issues.filter((issue) => issue.priority === priority),
        place: (issue) => (issue.priority === priority ? null : { priority })
      }))

    case 'project':
      return context.projects.map((entry) => ({
        key: String(entry.id),
        label: entry.name,
        mark: { type: 'dot', color: entry.color },
        issues: issues.filter((issue) => issue.projectId === entry.id),
        place: (issue) => (issue.projectId === entry.id ? null : { projectId: entry.id })
      }))

    case 'cycle': {
      const cycles = context.cycles.filter((cycle) => project === null || cycle.projectId === project)
      const many = project === null && context.projects.length > 1
      return [
        ...cycles.map(
          (cycle): Group => ({
            key: String(cycle.id),
            label: many ? `${context.projects.find((entry) => entry.id === cycle.projectId)?.key ?? ''} ${cycleName(cycle)}`.trim() : cycleName(cycle),
            mark: { type: 'icon', icon: 'cycle' },
            issues: issues.filter((issue) => issue.cycleId === cycle.id),
            // A cycle belongs to one project.
            place: (issue) => (issue.projectId === cycle.projectId && issue.cycleId !== cycle.id ? { cycleId: cycle.id } : null)
          })
        ),
        { key: 'none', label: 'No cycle', mark: { type: 'icon', icon: 'minus' }, issues: issues.filter((issue) => none(issue.cycleId)), place: (issue) => (issue.cycleId === null ? null : { cycleId: null }) }
      ]
    }

    case 'milestone': {
      const milestones = context.milestones.filter((milestone) => project === null || milestone.projectId === project)
      return [
        ...milestones.map(
          (milestone): Group => ({
            key: String(milestone.id),
            label: milestone.name,
            mark: { type: 'icon', icon: 'flag' },
            issues: issues.filter((issue) => issue.milestoneId === milestone.id),
            place: (issue) => (issue.projectId === milestone.projectId && issue.milestoneId !== milestone.id ? { milestoneId: milestone.id } : null)
          })
        ),
        { key: 'none', label: 'No milestone', mark: { type: 'icon', icon: 'minus' }, issues: issues.filter((issue) => none(issue.milestoneId)), place: (issue) => (issue.milestoneId === null ? null : { milestoneId: null }) }
      ]
    }

    case 'label':
      // An issue with several labels shows under each of them.
      return [
        ...context.labels.map(
          (label): Group => ({
            key: String(label.id),
            label: label.name,
            mark: { type: 'dot', color: label.color, round: true },
            issues: issues.filter((issue) => issue.labels.includes(label.id)),
            place: (issue) => (issue.labels.includes(label.id) ? null : { labels: [...issue.labels, label.id] })
          })
        ),
        { key: 'none', label: 'No label', mark: { type: 'icon', icon: 'minus' }, issues: issues.filter((issue) => issue.labels.length === 0), place: (issue) => (issue.labels.length === 0 ? null : { labels: [] }) }
      ]

    case 'parent': {
      const parents = context.issues.filter((entry) => issues.some((issue) => issue.parentId === entry.id))
      return [
        ...parents.map(
          (parent): Group => ({
            key: String(parent.id),
            label: `${parent.key} ${parent.title}`,
            mark: { type: 'icon', icon: 'issues' },
            issues: issues.filter((issue) => issue.parentId === parent.id),
            place: (issue) => (issue.id === parent.id || issue.parentId === parent.id ? null : { parentId: parent.id })
          })
        ),
        { key: 'none', label: 'No parent', mark: { type: 'icon', icon: 'minus' }, issues: issues.filter((issue) => none(issue.parentId)), place: (issue) => (issue.parentId === null ? null : { parentId: null }) }
      ]
    }
  }
}

/** How much of a set of issues is done, by count and by estimate. Cancelled work doesn't count either way. */
export function progress(issues: Issue[]): { total: number; started: number; done: number; points: number; pointsDone: number } {
  const counted = issues.filter((issue) => issue.statusKind !== 'cancelled')
  const done = counted.filter((issue) => issue.statusKind === 'completed')
  const points = (list: Issue[]) => list.reduce((sum, issue) => sum + (issue.estimate ?? 0), 0)
  return { total: counted.length, started: counted.filter((issue) => issue.statusKind === 'started').length, done: done.length, points: points(counted), pointsDone: points(done) }
}
