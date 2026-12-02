import { type MouseEvent } from 'react'
import { ago } from '../../lib/format'
import { Icon } from '../../shell/Icon'
import { actionsFor } from '../../shell/links'
import { confirm, menuAt, prompt, toast, type MenuEntry } from '../../shell/store'
import type { Issue, RelationKind } from './api'
import type { Group, Prop } from './display'
import { isBlocked } from './conditions'
import { GroupMark, IssueStatus, LabelChips } from './marks'
import { cycleName, isOpen, PriorityIcon, shortDate, statusesOf, today } from './meta'
import { edit, pickCycle, pickIssue, pickLabels, pickPriority, pickProject, pickStatusFor, type Anchor } from './Picker'
import { baseOf, projectOf, useIssues, type Draft } from './store'

export async function deleteIssues(issues: Issue[]) {
  if (issues.length === 0) return
  const one = issues.length === 1 ? issues[0] : null
  const ok = await confirm({
    title: one ? `Delete ${one.key}?` : `Delete ${issues.length} issues?`,
    message: one ? `“${one.title}” and its comments are deleted. This can't be undone.` : "They and their comments are deleted. This can't be undone. Archive them instead to keep them out of the way.",
    confirm: one ? 'Delete issue' : `Delete ${issues.length} issues`,
    danger: true
  })
  if (ok) void useIssues.getState().removeMany(issues.map((issue) => issue.id))
}

export const deleteIssue = (issue: Issue) => deleteIssues([issue])

/** Archives issues, or brings archived ones back. */
export function archiveIssues(issues: Issue[], archived: boolean) {
  const ids = issues.map((issue) => issue.id)
  void useIssues
    .getState()
    .patchMany(ids, { archived })
    .then(() =>
      toast('ok', archived ? (ids.length === 1 ? `Archived ${issues[0].key}` : `Archived ${ids.length} issues`) : ids.length === 1 ? `Restored ${issues[0].key}` : `Restored ${ids.length} issues`, {
        label: 'Undo',
        run: () => void useIssues.getState().patchMany(ids, { archived: !archived })
      })
    )
}

/** Makes a second issue with the same fields, for work that repeats. */
export async function copyIssue(issue: Issue) {
  const store = useIssues.getState()
  const created = await store.create({
    projectId: issue.projectId,
    title: `${issue.title} (copy)`,
    description: issue.description,
    status: issue.status,
    priority: issue.priority,
    estimate: issue.estimate,
    due: issue.due,
    cycleId: issue.cycleId,
    milestoneId: issue.milestoneId,
    parentId: issue.parentId,
    labels: issue.labels
  })
  if (created) toast('ok', `Created ${created.key}`, { label: 'Open', run: () => useIssues.getState().openIssue(created.id) })
}

export async function saveAsTemplate(issue: Issue) {
  const name = await prompt({ title: 'Save as a template', label: 'Template name', value: issue.title, confirm: 'Save template' })
  if (!name) return
  const saved = await useIssues.getState().saveTemplate({
    name,
    projectId: issue.projectId,
    data: { title: issue.title, description: issue.description, status: issue.status, priority: issue.priority, estimate: issue.estimate, labels: issue.labels },
    every: null,
    unit: null,
    next: null
  })
  if (saved) toast('ok', `Saved the template ${saved.name}`)
}

const RELATE: { kind: RelationKind; reversed?: boolean; label: string; placeholder: string }[] = [
  { kind: 'blocks', reversed: true, label: 'Mark as blocked by…', placeholder: 'Blocked by which issue?' },
  { kind: 'blocks', label: 'Mark as blocking…', placeholder: 'Blocking which issue?' },
  { kind: 'related', label: 'Mark as related to…', placeholder: 'Related to which issue?' },
  { kind: 'duplicate', label: 'Mark as a duplicate of…', placeholder: 'A duplicate of which issue?' }
]

/** Asks which issue, then relates the two. */
export function relateIssue(from: Anchor, issue: Issue, choice: (typeof RELATE)[number]) {
  pickIssue(from, choice.placeholder, [issue.id], (other) => {
    if (other === null) return
    void useIssues.getState().relate(choice.reversed ? other : issue.id, choice.reversed ? issue.id : other, choice.kind)
  })
}

export { RELATE }

/** A menu item has nothing to anchor a picker to, so it opens beside the row. */
const rowOf = (issue: Issue) => document.querySelector(`[data-issue="${issue.id}"]`)

export function issueMenu(issue: Issue): MenuEntry[] {
  const store = useIssues.getState()
  // Right-clicking one of several ticked issues acts on all of them.
  if (store.selected.length > 1 && store.selected.includes(issue.id)) return bulkMenu(store.issues.filter((entry) => store.selected.includes(entry.id)))
  const row = () => rowOf(issue)
  const target = `issue:${issue.id}`
  const pinned = store.favourites.includes(target)
  if (issue.archived !== null) {
    return [
      { label: 'Open', icon: 'arrowRight', run: () => store.openIssue(issue.id) },
      { label: 'Restore from the archive', icon: 'undo', run: () => archiveIssues([issue], false) },
      { label: 'Copy issue key', icon: 'copy', run: () => void navigator.clipboard?.writeText(issue.key) },
      'divider',
      { label: 'Delete issue', icon: 'trash', danger: true, run: () => void deleteIssue(issue) }
    ]
  }
  return [
    { label: 'Open', icon: 'arrowRight', run: () => store.openIssue(issue.id) },
    { label: 'Set status', icon: 'issues', run: () => edit.status(row(), issue) },
    { label: 'Set priority', icon: 'flag', run: () => edit.priority(row(), issue) },
    { label: 'Add labels', icon: 'tag', run: () => edit.labels(row(), issue) },
    { label: 'Add to cycle', icon: 'cycle', run: () => edit.cycle(row(), issue) },
    { label: 'Set milestone', icon: 'flag', run: () => edit.milestone(row(), issue) },
    { label: 'Move to project', icon: 'folder', run: () => edit.project(row(), issue) },
    'divider',
    { label: 'Add a sub-issue', icon: 'plus', run: () => store.compose({ projectId: issue.projectId, parentId: issue.id, cycleId: issue.cycleId, milestoneId: issue.milestoneId }) },
    { label: 'Set parent issue', icon: 'layers', run: () => edit.parent(row(), issue) },
    ...RELATE.map((choice): MenuEntry => ({ label: choice.label, icon: choice.kind === 'blocks' ? 'blocked' : choice.kind === 'related' ? 'link' : 'copy', run: () => relateIssue(row(), issue, choice) })),
    'divider',
    { label: pinned ? 'Remove from favourites' : 'Add to favourites', icon: 'star', run: () => void store.toggleFavourite(target) },
    { label: 'Copy issue key', icon: 'copy', run: () => void navigator.clipboard?.writeText(issue.key) },
    { label: 'Make a copy', icon: 'copy', run: () => void copyIssue(issue) },
    { label: 'Save as a template', icon: 'template', run: () => void saveAsTemplate(issue) },
    // What the other modules can do with an issue: start a branch for it, and so on.
    ...actionsFor(target),
    'divider',
    { label: 'Archive issue', icon: 'archive', run: () => archiveIssues([issue], true) },
    { label: 'Delete issue', icon: 'trash', danger: true, run: () => void deleteIssue(issue) }
  ]
}

/** The changes that can be made to several issues at once. Cycles and projects need them to share a project. */
export const bulk = {
  status: (from: Anchor, issues: Issue[]) => pickStatusFor(from, issues),
  priority: (from: Anchor, issues: Issue[]) => pickPriority(from, issues.every((issue) => issue.priority === issues[0].priority) ? issues[0].priority : -1, (priority) => void useIssues.getState().patchMany(ids(issues), { priority })),
  labels: (from: Anchor, issues: Issue[]) => {
    // Start from the labels they all share; what gets ticked or unticked is added to or taken from each.
    const shared = issues[0].labels.filter((label) => issues.every((issue) => issue.labels.includes(label)))
    let before = shared
    pickLabels(from, shared, (next) => {
      const added = next.filter((label) => !before.includes(label))
      const removed = before.filter((label) => !next.includes(label))
      before = next
      const store = useIssues.getState()
      for (const issue of store.issues.filter((entry) => issues.some((other) => other.id === entry.id))) {
        const labels = [...issue.labels.filter((label) => !removed.includes(label)), ...added.filter((label) => !issue.labels.includes(label))]
        void store.patch(issue.id, { labels })
      }
    })
  },
  cycle: (from: Anchor, issues: Issue[]) => pickCycle(from, issues[0].projectId, null, (cycleId) => void useIssues.getState().patchMany(ids(issues), { cycleId })),
  project: (from: Anchor, issues: Issue[]) =>
    pickProject(from, null, (projectId) => {
      const moving = issues.filter((issue) => issue.projectId !== projectId)
      void useIssues
        .getState()
        .patchMany(ids(moving), { projectId })
        .then(() => useIssues.getState().load())
    })
}

const ids = (issues: Issue[]) => issues.map((issue) => issue.id)
export const sameProject = (issues: Issue[]) => issues.every((issue) => issue.projectId === issues[0]?.projectId)

export function bulkMenu(issues: Issue[]): MenuEntry[] {
  const row = () => rowOf(issues[0])
  const archived = issues.every((issue) => issue.archived !== null)
  if (archived) {
    return [
      { label: `Restore ${issues.length} issues`, icon: 'undo', run: () => archiveIssues(issues, false) },
      'divider',
      { label: `Delete ${issues.length} issues`, icon: 'trash', danger: true, run: () => void deleteIssues(issues) }
    ]
  }
  return [
    { label: `Set the status of ${issues.length} issues`, icon: 'issues', run: () => bulk.status(row(), issues) },
    { label: 'Set priority', icon: 'flag', run: () => bulk.priority(row(), issues) },
    { label: 'Add or remove labels', icon: 'tag', run: () => bulk.labels(row(), issues) },
    ...(sameProject(issues) ? [{ label: 'Add to cycle', icon: 'cycle' as const, run: () => bulk.cycle(row(), issues) }] : []),
    { label: 'Move to project', icon: 'folder', run: () => bulk.project(row(), issues) },
    'divider',
    { label: `Archive ${issues.length} issues`, icon: 'archive', run: () => archiveIssues(issues, true) },
    { label: `Delete ${issues.length} issues`, icon: 'trash', danger: true, run: () => void deleteIssues(issues) }
  ]
}

/** What a new issue started from a group's "+" should already have. */
export function seedFor(entry: Group): Partial<Draft> {
  const state = useIssues.getState()
  const { groupBy } = state.display
  const id = entry.key === 'none' ? null : Number(entry.key)
  switch (groupBy) {
    case 'status': {
      const projectId = projectOf(state) ?? state.draft.projectId ?? state.projects[0]?.id ?? null
      const status = projectId === null ? undefined : statusesOf(state.statuses, projectId).find((other) => other.name.trim().toLowerCase() === entry.key)
      return { projectId, status: status?.key ?? null }
    }
    case 'priority':
      return { priority: Number(entry.key) }
    case 'project':
      return { projectId: id, cycleId: null, milestoneId: null }
    case 'cycle': {
      const cycle = state.cycles.find((other) => other.id === id)
      return cycle ? { projectId: cycle.projectId, cycleId: cycle.id } : { cycleId: null }
    }
    case 'milestone': {
      const milestone = state.milestones.find((other) => other.id === id)
      return milestone ? { projectId: milestone.projectId, milestoneId: milestone.id } : { milestoneId: null }
    }
    case 'label':
      return { labels: id === null ? [] : [id] }
    case 'parent': {
      const parent = state.issues.find((other) => other.id === id)
      return parent ? { projectId: parent.projectId, parentId: parent.id } : {}
    }
    case 'none':
      return {}
  }
}

/** Ticks every row between the one last focused and this one, in the order shown. */
export function selectTo(groups: Group[], id: number) {
  const store = useIssues.getState()
  const order = [...new Set(groups.flatMap((entry) => entry.issues.map((issue) => issue.id)))]
  const from = order.indexOf(store.selected[store.selected.length - 1] ?? store.focused ?? id)
  const to = order.indexOf(id)
  if (from < 0 || to < 0) return store.toggleSelected(id)
  const range = order.slice(Math.min(from, to), Math.max(from, to) + 1)
  store.select([...new Set([...store.selected, ...range])])
}

export function List({ groups }: { groups: Group[] }) {
  const grouped = useIssues((s) => s.display.groupBy !== 'none')
  const archive = useIssues((s) => baseOf(s).kind === 'archive')
  return (
    <div className="scroll issue-list" role="list">
      {groups.map((entry) => (
        <section key={entry.key}>
          {grouped && (
            <header className="issue-group">
              <GroupMark mark={entry.mark} />
              <span className="issue-group-name">{entry.label}</span>
              <span className="issue-group-count">{entry.issues.length}</span>
              {!archive && (
                <button className="icon-btn" title={`New issue in ${entry.label}`} onClick={() => useIssues.getState().compose(seedFor(entry))}>
                  <Icon name="plus" size={14} />
                </button>
              )}
            </header>
          )}
          {entry.issues.map((issue) => (
            <Row key={issue.id} issue={issue} groups={groups} />
          ))}
        </section>
      ))}
    </div>
  )
}

function Row({ issue, groups }: { issue: Issue; groups: Group[] }) {
  const focused = useIssues((s) => s.focused === issue.id)
  const selected = useIssues((s) => s.selected.includes(issue.id))
  const selecting = useIssues((s) => s.selected.length > 0)
  const peeked = useIssues((s) => s.peek === issue.id)
  const props = useIssues((s) => s.display.props)
  const cycle = useIssues((s) => (issue.cycleId === null ? undefined : s.cycles.find((entry) => entry.id === issue.cycleId)))
  const milestone = useIssues((s) => (issue.milestoneId === null ? undefined : s.milestones.find((entry) => entry.id === issue.milestoneId)))
  const project = useIssues((s) => s.projects.find((entry) => entry.id === issue.projectId))
  const parent = useIssues((s) => (issue.parentId === null ? undefined : s.issues.find((entry) => entry.id === issue.parentId)))
  // Counted here rather than passed in, so a row only redraws when its own sub-issues change.
  const subs = useIssues((s) => {
    let total = 0
    let done = 0
    for (const other of s.issues) {
      if (other.parentId !== issue.id) continue
      total += 1
      if (!isOpen(other)) done += 1
    }
    return total === 0 ? '' : `${done}/${total}`
  })
  const blocked = useIssues((s) => isOpen(issue) && isBlocked(issue, s))
  const store = useIssues.getState()
  const has = (prop: Prop) => props.includes(prop)
  const overdue = issue.due !== null && issue.due < today() && isOpen(issue)
  const stop = (run: (event: MouseEvent) => void) => (event: MouseEvent) => {
    event.stopPropagation()
    run(event)
  }
  const click = (event: MouseEvent) => {
    if (event.shiftKey) return selectTo(groups, issue.id)
    if (event.ctrlKey || event.metaKey || selecting) return store.toggleSelected(issue.id)
    // With the preview open, a click moves the preview rather than leaving the list.
    if (store.peek !== null) return store.setPeek(issue.id)
    store.openIssue(issue.id)
  }
  return (
    <div
      role="listitem"
      tabIndex={-1}
      data-issue={issue.id}
      className={`issue-row ${focused ? 'focused' : ''} ${selected ? 'selected' : ''} ${peeked ? 'peeked' : ''}`}
      onClick={click}
      onMouseEnter={() => store.focus(issue.id)}
      onContextMenu={(event) => menuAt(event, issueMenu(issue))}
    >
      <button className={`issue-check ${selected ? 'on' : ''}`} role="checkbox" aria-checked={selected} title={selected ? 'Deselect (X)' : 'Select (X)'} onClick={stop((event) => (event.shiftKey ? selectTo(groups, issue.id) : store.toggleSelected(issue.id)))}>
        {selected && <Icon name="check" size={11} strokeWidth={2.4} />}
      </button>
      {has('priority') && (
        <button className="issue-cell" title="Set priority" onClick={stop((event) => edit.priority(event, issue))}>
          <PriorityIcon priority={issue.priority} />
        </button>
      )}
      {has('key') && <span className="issue-key">{issue.key}</span>}
      {has('status') && (
        <button className="issue-cell" title="Set status" onClick={stop((event) => edit.status(event, issue))}>
          <IssueStatus issue={issue} />
        </button>
      )}
      <span className="issue-title">
        {parent && <span className="issue-parent">{parent.title} ›</span>}
        {issue.title}
      </span>
      {blocked && (
        <span className="issue-blocked" title="Blocked by an issue that is still open">
          <Icon name="blocked" size={12} />
          Blocked
        </span>
      )}
      {has('subIssues') && subs && (
        <span className="issue-label" title="Sub-issues done">
          <Icon name="layers" size={12} />
          {subs}
        </span>
      )}
      <span className="issue-tags">
        {has('labels') && <LabelChips ids={issue.labels} />}
        {has('project') && project && (
          <span className="issue-label">
            <span className="nav-dot" style={{ ['--dot' as string]: project.color }} />
            {project.name}
          </span>
        )}
        {has('milestone') && milestone && (
          <span className="issue-label">
            <Icon name="flag" size={12} />
            {milestone.name}
          </span>
        )}
        {has('cycle') && cycle && (
          <span className="issue-label">
            <Icon name="cycle" size={12} />
            {cycleName(cycle)}
          </span>
        )}
      </span>
      {has('estimate') && issue.estimate !== null && (
        <span className="issue-estimate" title="Estimate">
          {issue.estimate}
        </span>
      )}
      {has('due') && issue.due && (
        <span className={`issue-due ${overdue ? 'overdue' : ''}`} title={overdue ? 'Overdue' : 'Due'}>
          <Icon name="calendar" size={12} />
          {shortDate(issue.due)}
        </span>
      )}
      {has('updated') && (
        <span className="issue-date" title="Updated">
          {ago(issue.updated)}
        </span>
      )}
      {has('created') && (
        <span className="issue-date" title="Created">
          {new Date(issue.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
        </span>
      )}
    </div>
  )
}
