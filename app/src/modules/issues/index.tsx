import { describeRef, registerAction, registerLinkKind, type LinkInfo } from '../../shell/links'
import type { ModuleDef, PaletteCommand } from '../../shell/modules'
import { useShell } from '../../shell/store'
import './issues.css'
import { pickFilter } from './Filters'
import { archiveIssues, bulk, deleteIssues } from './List'
import type { Issue } from './api'
import { isOpen, statusName } from './meta'
import { Nav } from './Nav'
import { edit } from './Picker'
import { groupsOf, useIssues } from './store'
import { View } from './View'

/** The issues in the order the list shows them, for moving up and down with the keyboard. */
function ordered(): Issue[] {
  return [...new Map(groupsOf(useIssues.getState()).flatMap((entry) => entry.issues).map((issue) => [issue.id, issue])).values()]
}

function move(by: number, extend: boolean) {
  const store = useIssues.getState()
  const list = ordered()
  if (list.length === 0) return
  const at = list.findIndex((issue) => issue.id === store.focused)
  const next = list[Math.max(0, Math.min(list.length - 1, at < 0 ? 0 : at + by))]
  // Shift with the arrows ticks rows along the way.
  if (extend) store.select([...new Set([...store.selected, ...(at < 0 ? [] : [list[at].id]), next.id])])
  store.focus(next.id)
  if (store.peek !== null) store.setPeek(next.id)
  document.querySelector(`[data-issue="${next.id}"]`)?.scrollIntoView({ block: 'nearest' })
}

function onKey(event: KeyboardEvent): boolean {
  const store = useIssues.getState()
  if (store.composing || store.picker || store.projectDialog || store.cycleDialog || store.templatesOpen) return false
  if (event.ctrlKey || event.metaKey) {
    // Ctrl+A ticks everything the list shows.
    if (event.key.toLowerCase() !== 'a' || store.open !== null || store.scope.kind === 'roadmap') return false
    store.select(ordered().map((issue) => issue.id))
    return true
  }
  if (event.altKey) return false
  const listing = store.open === null && store.scope.kind !== 'roadmap' && !(store.scope.kind === 'project' && store.tab === 'overview')
  // On the detail page the open issue is the target; in the list it is the ticked rows, or the highlighted one.
  const one = store.issues.find((issue) => issue.id === (store.open ?? store.focused))
  const many = listing && store.selected.length > 0 ? store.issues.filter((issue) => store.selected.includes(issue.id)) : []
  const targets = many.length > 0 ? many : one ? [one] : []
  const anchor = listing && targets[0] ? document.querySelector(`[data-issue="${targets[0].id}"]`) : null
  switch (event.key) {
    case 'c':
      if (store.projects.length === 0) store.setProjectDialog({ project: null })
      else store.compose()
      return true
    case '/': {
      const search = document.querySelector<HTMLInputElement>('[data-issue-search]')
      if (!search) return false
      search.focus()
      return true
    }
    case 'f': {
      const filter = document.querySelector('[data-issue-filter]')
      if (!filter) return false
      pickFilter(filter)
      return true
    }
    case 'Escape':
      if (store.selected.length > 0) store.select([])
      else if (store.peek !== null) store.setPeek(null)
      else if (store.open !== null) store.openIssue(null)
      else return false
      return true
  }
  if (listing) {
    switch (event.key) {
      case 'j':
      case 'ArrowDown':
        move(1, event.shiftKey)
        return true
      case 'k':
      case 'ArrowUp':
        move(-1, event.shiftKey)
        return true
      case 'Enter':
        if (!one) return false
        store.openIssue(one.id)
        return true
      case 'x':
        if (!one) return false
        store.toggleSelected(one.id)
        return true
      case ' ':
        if (!one || store.layout !== 'list') return false
        store.setPeek(store.peek === one.id ? null : one.id)
        return true
    }
  }
  if (targets.length === 0) return false
  const archived = targets.every((issue) => issue.archived !== null)
  switch (event.key) {
    case 's':
      if (archived) return false
      bulk.status(anchor, targets)
      return true
    case 'p':
      if (archived) return false
      bulk.priority(anchor, targets)
      return true
    case 'l':
      if (archived) return false
      if (targets.length === 1) edit.labels(anchor, targets[0])
      else bulk.labels(anchor, targets)
      return true
    case 'e':
      archiveIssues(targets, !archived)
      return true
    case 'Delete':
    case 'Backspace':
      void deleteIssues(targets)
      return true
  }
  return false
}

function commands(): PaletteCommand[] {
  const store = useIssues.getState()
  const list: PaletteCommand[] = [
    { label: 'New issue', hint: 'C', icon: 'plus', run: () => (store.projects.length ? store.compose() : store.setProjectDialog({ project: null })) },
    { label: 'New project', icon: 'folder', run: () => store.setProjectDialog({ project: null }) },
    { label: 'Show all issues', icon: 'layers', run: () => store.setScope({ kind: 'all' }) },
    { label: 'Show active issues', icon: 'play', run: () => store.setScope({ kind: 'active' }) },
    { label: 'Show the backlog', icon: 'inbox', run: () => store.setScope({ kind: 'backlog' }) },
    { label: 'Show the roadmap', icon: 'roadmap', run: () => store.setScope({ kind: 'roadmap' }) },
    { label: 'Show archived issues', icon: 'archive', run: () => store.setScope({ kind: 'archive' }) },
    { label: 'Show issues as a list', icon: 'list', run: () => store.setLayout('list') },
    { label: 'Show issues as a board', icon: 'board', run: () => store.setLayout('board') },
    { label: 'Show insights for these issues', icon: 'chart', run: () => store.setLayout('insights') },
    { label: 'Manage issue templates', icon: 'template', run: () => store.setTemplatesOpen(true) }
  ]
  for (const view of store.views) {
    list.push({ label: `Show the view ${view.name}`, hint: 'View', icon: 'layers', run: () => store.setScope({ kind: 'view', id: view.id }) })
  }
  for (const project of store.projects) {
    list.push({ label: `Show ${project.name}`, hint: project.key, icon: 'folder', run: () => store.setScope({ kind: 'project', id: project.id }) })
  }
  for (const issue of store.issues) {
    if (issue.archived === null) list.push({ label: `${issue.key} ${issue.title}`, hint: 'Issue', icon: 'issues', run: () => store.openIssue(issue.id) })
  }
  // A palette entry may be run from another module; bring this one forward first.
  return list.map((command) => ({ ...command, run: () => (useShell.getState().setModule('issues'), command.run()) }))
}

/** What an issue's status is called, for showing it in other modules. */
const statusOfIssue = (issue: Issue) => statusName(useIssues.getState().statuses, issue.projectId, issue.status)

const info = (issue: Issue): LinkInfo => ({ ref: `issue:${issue.id}`, title: `${issue.key} ${issue.title}`, hint: statusOfIssue(issue), icon: 'issues', faded: !isOpen(issue) || issue.archived !== null })

/** An issue is referred to by its id, or by its key (`VOX-12`) where it is mentioned in text. */
async function find(id: string): Promise<Issue | undefined> {
  if (!useIssues.getState().loaded) await useIssues.getState().load()
  return useIssues.getState().issues.find((issue) => String(issue.id) === id || issue.key === id)
}

registerLinkKind({
  kind: 'issue',
  label: 'Issues',
  icon: 'issues',
  describe: async (id) => {
    const issue = await find(id)
    return issue ? info(issue) : null
  },
  open: async (id) => {
    const issue = await find(id)
    if (!issue) throw new Error(`There is no issue ${id} any more`)
    useIssues.getState().openIssue(issue.id)
  },
  search: async (query) => {
    if (!useIssues.getState().loaded) await useIssues.getState().load()
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return useIssues
      .getState()
      .issues.filter((issue) => words.every((word) => `${issue.key} ${issue.title}`.toLowerCase().includes(word)))
      .sort((a, b) => b.updated - a.updated)
      .slice(0, 12)
      .map(info)
  }
})

// Offered on other modules' things. The new-issue dialog opens filled in, and the issue is linked on creation.
for (const kind of ['mail', 'commit', 'file', 'project']) {
  registerAction([kind], {
    label: 'Create an issue from this',
    icon: 'issues',
    run: async (id) => {
      const from = `${kind}:${id}`
      const source = await describeRef(from)
      const store = useIssues.getState()
      if (!store.loaded) await store.load()
      useShell.getState().setModule('issues')
      if (useIssues.getState().projects.length === 0) return useIssues.getState().setProjectDialog({ project: null })
      useIssues.getState().compose({ title: kind === 'file' || kind === 'project' ? '' : (source?.title ?? ''), description: source?.hint && kind === 'mail' ? `From an email by ${source.hint}.` : '', from })
    }
  })
}

// Other modules show and link issues before this one is ever opened.
void useIssues.getState().load()

const module: ModuleDef = {
  id: 'issues',
  label: 'Issues',
  icon: 'issues',
  View,
  Nav,
  useBadge: () => useIssues((s) => s.issues.filter((issue) => issue.archived === null && (issue.statusKind === 'unstarted' || issue.statusKind === 'started')).length),
  commands,
  onKey
}

export default module
