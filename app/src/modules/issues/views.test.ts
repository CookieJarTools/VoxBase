import { describe, expect, it } from 'vitest'
import type { Issue, Kind, StatusDef } from './api'
import { group, progress, readDisplay } from './display'
import { describe as words, isBlocked, passes, prune, readConditions, type Context } from './conditions'

const KINDS: [string, string, Kind][] = [
  ['backlog', 'Backlog', 'backlog'],
  ['todo', 'Todo', 'unstarted'],
  ['in_progress', 'In progress', 'started'],
  ['done', 'Done', 'completed'],
  ['cancelled', 'Cancelled', 'cancelled']
]

const statusesFor = (projectId: number, extra: [string, string, Kind][] = []): StatusDef[] =>
  [...KINDS, ...extra].map(([key, name, kind], index) => ({ id: projectId * 100 + index, projectId, key, name, kind, color: '', position: index + 1 }))

let next = 1
function issue(change: Partial<Issue> = {}): Issue {
  const id = next++
  const status = change.status ?? 'backlog'
  const kind = [...KINDS, ['qa', 'In QA', 'started'] as [string, string, Kind]].find(([key]) => key === status)?.[2] ?? 'backlog'
  return { id, projectId: 1, number: id, key: `VOX-${id}`, title: `Issue ${id}`, description: '', status, statusKind: kind, priority: 0, estimate: null, due: null, cycleId: null, parentId: null, milestoneId: null, labels: [], sort: id, created: 0, updated: 0, completed: null, archived: null, ...change }
}

function context(issues: Issue[], change: Partial<Context> = {}): Context {
  return {
    issues,
    projects: [
      { id: 1, key: 'VOX', name: 'VoxBase', color: '#fff', description: '', created: 0, state: 'started', starts: null, target: null, autoCloseDays: 0, autoArchiveDays: 0 },
      { id: 2, key: 'ENG', name: 'Engine', color: '#fff', description: '', created: 0, state: 'started', starts: null, target: null, autoCloseDays: 0, autoArchiveDays: 0 }
    ],
    statuses: [...statusesFor(1), ...statusesFor(2, [['qa', 'In QA', 'started']])],
    labels: [
      { id: 1, name: 'bug', color: '#f00' },
      { id: 2, name: 'ui', color: '#0f0' }
    ],
    cycles: [],
    milestones: [],
    relations: [],
    ...change
  }
}

describe('filters', () => {
  it('matches any of a condition’s values, and every condition', () => {
    const urgentBug = issue({ priority: 1, labels: [1] })
    const lowBug = issue({ priority: 4, labels: [1] })
    const urgentUi = issue({ priority: 1, labels: [2] })
    const all = context([urgentBug, lowBug, urgentUi])
    const conditions = [
      { field: 'priority' as const, not: false, values: [1, 2] },
      { field: 'label' as const, not: false, values: [1] }
    ]
    expect([urgentBug, lowBug, urgentUi].filter((entry) => passes(entry, conditions, all))).toEqual([urgentBug])
    expect(passes(lowBug, [{ field: 'priority', not: true, values: [1, 2] }], all)).toBe(true)
    expect(passes(issue(), [{ field: 'label', not: false, values: ['none'] }], all)).toBe(true)
  })

  it('matches statuses by name across projects', () => {
    const here = issue({ status: 'in_progress' })
    const there = issue({ projectId: 2, status: 'in_progress' })
    const qa = issue({ projectId: 2, status: 'qa' })
    const all = context([here, there, qa])
    const started = [here, there, qa].filter((entry) => passes(entry, [{ field: 'status', not: false, values: ['in progress'] }], all))
    expect(started).toEqual([here, there])
    expect(passes(qa, [{ field: 'kind', not: false, values: ['started'] }], all)).toBe(true)
  })

  it('reads due dates against today', () => {
    const now = new Date(2026, 11, 10, 12).getTime()
    const all = context([])
    const due = (date: string | null, value: string, change: Partial<Issue> = {}) => passes(issue({ due: date, ...change }), [{ field: 'due', not: false, values: [value] }], all, now)
    expect(due('2026-12-09', 'overdue')).toBe(true)
    expect(due('2026-12-09', 'overdue', { status: 'done' })).toBe(false)
    expect(due('2026-12-15', 'week')).toBe(true)
    expect(due('2026-12-25', 'week')).toBe(false)
    expect(due('2026-12-25', 'month')).toBe(true)
    expect(due(null, 'none')).toBe(true)
  })

  it('calls an issue blocked only while its blocker is open', () => {
    const blocker = issue()
    const held = issue()
    const relations = [{ id: 1, issueId: blocker.id, otherId: held.id, kind: 'blocks' as const }]
    expect(isBlocked(held, { issues: [blocker, held], relations })).toBe(true)
    expect(isBlocked(blocker, { issues: [blocker, held], relations })).toBe(false)
    expect(isBlocked(held, { issues: [{ ...blocker, statusKind: 'completed' }, held], relations })).toBe(false)
  })

  it('describes a condition and drops values that have gone', () => {
    const all = context([])
    expect(words({ field: 'priority', not: false, values: [1, 2] }, all)).toBe('Priority is Urgent or High')
    expect(words({ field: 'label', not: true, values: [1] }, all)).toBe('Label is not bug')
    expect(prune([{ field: 'label', not: false, values: [1, 99] }, { field: 'project', not: false, values: [42] }], all)).toEqual([{ field: 'label', not: false, values: [1] }])
    expect(readConditions([{ field: 'nope', values: [1] }, { field: 'priority', values: [1, {}] }, null])).toEqual([{ field: 'priority', not: false, values: [1] }])
  })
})

describe('grouping', () => {
  it('puts one project’s statuses in its own order', () => {
    const issues = [issue({ status: 'done' }), issue({ status: 'todo', priority: 4 }), issue({ status: 'todo', priority: 1 })]
    const groups = group(issues, { groupBy: 'status', orderBy: 'priority', showEmpty: true }, context(issues), 1)
    expect(groups.map((entry) => entry.label)).toEqual(['Backlog', 'Todo', 'In progress', 'Done', 'Cancelled'])
    expect(groups[1].issues.map((entry) => entry.priority)).toEqual([1, 4])
    expect(group(issues, { groupBy: 'status', orderBy: 'priority', showEmpty: false }, context(issues), 1).map((entry) => entry.label)).toEqual(['Todo', 'Done'])
  })

  it('merges statuses of the same name across projects and moves an issue within its own project', () => {
    const here = issue({ status: 'todo' })
    const issues = [here, issue({ projectId: 2, status: 'qa' })]
    const groups = group(issues, { groupBy: 'status', orderBy: 'manual', showEmpty: true }, context(issues), null)
    expect(groups.map((entry) => entry.label)).toEqual(['Backlog', 'Todo', 'In progress', 'In QA', 'Done', 'Cancelled'])
    const qa = groups.find((entry) => entry.label === 'In QA')!
    // VoxBase has no "In QA", so the issue takes its first started status instead.
    expect(qa.place(here)).toEqual({ status: 'in_progress' })
    expect(groups.find((entry) => entry.label === 'Todo')!.place(here)).toBeNull()
  })

  it('shows an issue under each of its labels', () => {
    const both = issue({ labels: [1, 2] })
    const none = issue()
    const groups = group([both, none], { groupBy: 'label', orderBy: 'manual', showEmpty: false }, context([both, none]), null)
    expect(groups.map((entry) => [entry.label, entry.issues.length])).toEqual([['bug', 1], ['ui', 1], ['No label', 1]])
    expect(groups[2].place(both)).toEqual({ labels: [] })
  })

  it('counts progress without cancelled work', () => {
    const done = progress([issue({ status: 'done', estimate: 3 }), issue({ status: 'in_progress', estimate: 5 }), issue({ status: 'cancelled', estimate: 8 }), issue()])
    expect(done).toEqual({ total: 3, started: 1, done: 1, points: 8, pointsDone: 3 })
  })

  it('fills in display options that are missing or wrong', () => {
    const display = readDisplay({ groupBy: 'nonsense', orderBy: 'due', props: ['due', 'key', 'bogus'] })
    expect(display.groupBy).toBe('status')
    expect(display.orderBy).toBe('due')
    expect(display.props).toEqual(['key', 'due'])
  })
})
