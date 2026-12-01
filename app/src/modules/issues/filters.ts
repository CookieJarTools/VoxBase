import type { Cycle, Issue, Kind, Label, Milestone, Project, Relation, StatusDef } from './api'
import { addDays, cycleName, cycleState, dateOf, isOpen, KINDS, PRIORITIES, statusOf } from './meta'

/** What a filter can look at. */
export type Field = 'status' | 'kind' | 'priority' | 'label' | 'project' | 'cycle' | 'milestone' | 'due' | 'estimate' | 'relation' | 'tree' | 'created' | 'updated' | 'completed'

/** One line of a filter: the issue's `field` is (or with `not`, is not) any of `values`. */
export interface Condition {
  field: Field
  not: boolean
  values: (string | number)[]
}

export interface FilterOption {
  id: string | number
  label: string
}

/** Everything a filter may need to look up. */
export interface Context {
  issues: Issue[]
  projects: Project[]
  statuses: StatusDef[]
  labels: Label[]
  cycles: Cycle[]
  milestones: Milestone[]
  relations: Relation[]
}

export const FIELDS: { id: Field; label: string }[] = [
  { id: 'status', label: 'Status' },
  { id: 'kind', label: 'Status type' },
  { id: 'priority', label: 'Priority' },
  { id: 'label', label: 'Label' },
  { id: 'project', label: 'Project' },
  { id: 'cycle', label: 'Cycle' },
  { id: 'milestone', label: 'Milestone' },
  { id: 'due', label: 'Due date' },
  { id: 'estimate', label: 'Estimate' },
  { id: 'relation', label: 'Relations' },
  { id: 'tree', label: 'Sub-issues' },
  { id: 'created', label: 'Created' },
  { id: 'updated', label: 'Updated' },
  { id: 'completed', label: 'Completed' }
]

export const fieldLabel = (field: Field) => FIELDS.find((entry) => entry.id === field)?.label ?? field

const PAST: FilterOption[] = [
  { id: 'day', label: 'In the past day' },
  { id: 'week', label: 'In the past week' },
  { id: 'month', label: 'In the past month' },
  { id: 'quarter', label: 'In the past three months' }
]
const PAST_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, quarter: 91 }

/** Statuses are matched by name, so "In progress" means the same in every project. */
const nameKey = (name: string) => name.trim().toLowerCase()

/** The values a field can be filtered on, for the picker. */
export function optionsFor(field: Field, context: Context): FilterOption[] {
  switch (field) {
    case 'status': {
      const seen = new Map<string, string>()
      for (const status of [...context.statuses].sort((a, b) => KINDS.findIndex((kind) => kind.id === a.kind) - KINDS.findIndex((kind) => kind.id === b.kind) || a.position - b.position)) {
        if (!seen.has(nameKey(status.name))) seen.set(nameKey(status.name), status.name)
      }
      return [...seen].map(([id, label]) => ({ id, label }))
    }
    case 'kind':
      return KINDS.map((kind) => ({ id: kind.id, label: kind.label }))
    case 'priority':
      return PRIORITIES.map((priority) => ({ id: priority.id, label: priority.label }))
    case 'label':
      return [{ id: 'none', label: 'No label' }, ...context.labels.map((label) => ({ id: label.id, label: label.name }))]
    case 'project':
      return context.projects.map((project) => ({ id: project.id, label: project.name }))
    case 'cycle':
      return [
        { id: 'none', label: 'No cycle' },
        { id: 'current', label: 'Current cycle' },
        { id: 'upcoming', label: 'Upcoming cycles' },
        ...context.cycles.map((cycle) => ({ id: cycle.id, label: `${context.projects.find((project) => project.id === cycle.projectId)?.key ?? ''} ${cycleName(cycle)}`.trim() }))
      ]
    case 'milestone':
      return [{ id: 'none', label: 'No milestone' }, ...context.milestones.map((milestone) => ({ id: milestone.id, label: milestone.name }))]
    case 'due':
      return [
        { id: 'overdue', label: 'Overdue' },
        { id: 'week', label: 'Due within a week' },
        { id: 'month', label: 'Due within a month' },
        { id: 'any', label: 'Has a due date' },
        { id: 'none', label: 'No due date' }
      ]
    case 'estimate':
      return [
        { id: 'any', label: 'Has an estimate' },
        { id: 'none', label: 'No estimate' }
      ]
    case 'relation':
      return [
        { id: 'blocked', label: 'Blocked' },
        { id: 'blocking', label: 'Blocking another issue' },
        { id: 'related', label: 'Has related issues' },
        { id: 'duplicate', label: 'Is a duplicate' }
      ]
    case 'tree':
      return [
        { id: 'parent', label: 'Has sub-issues' },
        { id: 'sub', label: 'Is a sub-issue' },
        { id: 'top', label: 'Is not a sub-issue' }
      ]
    case 'created':
    case 'updated':
    case 'completed':
      return PAST
  }
}

/** Whether an issue is held up: something that blocks it is still open. */
export function isBlocked(issue: Issue, context: Pick<Context, 'issues' | 'relations'>): boolean {
  return context.relations.some((relation) => {
    if (relation.kind !== 'blocks' || relation.otherId !== issue.id) return false
    const blocker = context.issues.find((other) => other.id === relation.issueId)
    return !!blocker && isOpen(blocker) && blocker.archived === null
  })
}

function matchesValue(issue: Issue, field: Field, value: string | number, context: Context, now: number, day: string): boolean {
  switch (field) {
    case 'status': {
      const status = statusOf(context.statuses, issue)
      return !!status && nameKey(status.name) === value
    }
    case 'kind':
      return issue.statusKind === (value as Kind)
    case 'priority':
      return issue.priority === value
    case 'label':
      return value === 'none' ? issue.labels.length === 0 : issue.labels.includes(value as number)
    case 'project':
      return issue.projectId === value
    case 'cycle': {
      if (value === 'none') return issue.cycleId === null
      if (typeof value === 'number') return issue.cycleId === value
      const cycle = context.cycles.find((entry) => entry.id === issue.cycleId)
      return !!cycle && cycleState(cycle) === value
    }
    case 'milestone':
      return value === 'none' ? issue.milestoneId === null : issue.milestoneId === value
    case 'due':
      if (value === 'none') return issue.due === null
      if (issue.due === null) return false
      if (value === 'any') return true
      if (value === 'overdue') return issue.due < day && isOpen(issue)
      return issue.due >= day && issue.due <= addDays(day, value === 'week' ? 7 : 30)
    case 'estimate':
      return (issue.estimate === null) === (value === 'none')
    case 'relation':
      if (value === 'blocked') return isBlocked(issue, context)
      if (value === 'blocking') return context.relations.some((relation) => relation.kind === 'blocks' && relation.issueId === issue.id)
      if (value === 'duplicate') return context.relations.some((relation) => relation.kind === 'duplicate' && relation.issueId === issue.id)
      return context.relations.some((relation) => relation.kind === 'related' && (relation.issueId === issue.id || relation.otherId === issue.id))
    case 'tree':
      if (value === 'sub') return issue.parentId !== null
      if (value === 'top') return issue.parentId === null
      return context.issues.some((other) => other.parentId === issue.id)
    case 'created':
    case 'updated':
    case 'completed': {
      const when = issue[field]
      return when !== null && when >= now - (PAST_DAYS[value as string] ?? 0) * 86_400_000
    }
  }
}

/** Whether an issue passes every condition. */
export function passes(issue: Issue, conditions: Condition[], context: Context, now = Date.now()): boolean {
  const day = dateOf(now)
  return conditions.every((condition) => {
    if (condition.values.length === 0) return true
    const any = condition.values.some((value) => matchesValue(issue, condition.field, value, context, now, day))
    return any !== condition.not
  })
}

/** A condition in words, such as "Priority is Urgent or High". */
export function describe(condition: Condition, context: Context): string {
  const options = optionsFor(condition.field, context)
  const names = condition.values.map((value) => options.find((option) => option.id === value)?.label ?? String(value))
  const joined = names.length > 2 ? `${names.length} values` : names.join(' or ')
  return `${fieldLabel(condition.field)} ${condition.not ? 'is not' : 'is'} ${joined}`
}

/** Drops values that no longer exist, such as a deleted label, and conditions left with none. */
export function prune(conditions: Condition[], context: Context): Condition[] {
  return conditions
    .map((condition) => {
      const valid = new Set(optionsFor(condition.field, context).map((option) => option.id))
      return { ...condition, values: condition.values.filter((value) => valid.has(value)) }
    })
    .filter((condition) => condition.values.length > 0)
}

/** Reads conditions back from storage, keeping only what is well formed. */
export function readConditions(raw: unknown): Condition[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    const condition = entry as Partial<Condition> | null
    if (!condition || !FIELDS.some((field) => field.id === condition.field) || !Array.isArray(condition.values)) return []
    return [{ field: condition.field as Field, not: !!condition.not, values: condition.values.filter((value) => typeof value === 'string' || typeof value === 'number') }]
  })
}
