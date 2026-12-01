import { describeRef, registerAction, registerLinkKind, type LinkInfo } from '../../shell/links'
import type { ModuleDef, PaletteCommand } from '../../shell/modules'
import { useShell } from '../../shell/store'
import './issues.css'
import { deleteIssue, groupByStatus } from './List'
import type { Issue } from './api'
import { isOpen, statusLabel } from './meta'
import { Nav } from './Nav'
import { edit } from './Picker'
import { useIssues, visibleIssues } from './store'
import { View } from './View'

/** The issues in the order the list shows them, for moving up and down with the keyboard. */
function ordered() {
  return groupByStatus(visibleIssues(useIssues.getState())).flatMap((group) => group.issues)
}

function move(by: number) {
  const store = useIssues.getState()
  const list = ordered()
  if (list.length === 0) return
  const at = list.findIndex((issue) => issue.id === store.focused)
  const next = list[Math.max(0, Math.min(list.length - 1, at < 0 ? 0 : at + by))]
  store.focus(next.id)
  document.querySelector(`[data-issue="${next.id}"]`)?.scrollIntoView({ block: 'nearest' })
}

function onKey(event: KeyboardEvent): boolean {
  const store = useIssues.getState()
  if (store.composing || store.picker || store.projectDialog || store.cycleDialog) return false
  if (event.ctrlKey || event.metaKey || event.altKey) return false
  // On the detail page the open issue is the target; in the list it is the highlighted row.
  const target = store.issues.find((issue) => issue.id === (store.open ?? store.focused))
  const anchor = store.open === null && target ? document.querySelector(`[data-issue="${target.id}"]`) : null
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
    case 'Escape':
      if (store.open === null) return false
      store.openIssue(null)
      return true
  }
  if (store.open === null) {
    switch (event.key) {
      case 'j':
      case 'ArrowDown':
        move(1)
        return true
      case 'k':
      case 'ArrowUp':
        move(-1)
        return true
      case 'Enter':
        if (!target) return false
        store.openIssue(target.id)
        return true
    }
  }
  if (!target) return false
  switch (event.key) {
    case 's':
      edit.status(anchor, target)
      return true
    case 'p':
      edit.priority(anchor, target)
      return true
    case 'l':
      edit.labels(anchor, target)
      return true
    case 'Delete':
      void deleteIssue(target)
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
    { label: 'Show the backlog', icon: 'archive', run: () => store.setScope({ kind: 'backlog' }) },
    { label: store.layout === 'list' ? 'Show issues as a board' : 'Show issues as a list', icon: store.layout === 'list' ? 'board' : 'list', run: () => store.setLayout(store.layout === 'list' ? 'board' : 'list') }
  ]
  for (const project of store.projects) {
    list.push({ label: `Show ${project.name}`, hint: project.key, icon: 'folder', run: () => store.setScope({ kind: 'project', id: project.id }) })
  }
  for (const issue of store.issues) {
    list.push({ label: `${issue.key} ${issue.title}`, hint: 'Issue', icon: 'issues', run: () => store.openIssue(issue.id) })
  }
  // A palette entry may be run from another module; bring this one forward first.
  return list.map((command) => ({ ...command, run: () => (useShell.getState().setModule('issues'), command.run()) }))
}

const info = (issue: Issue): LinkInfo => ({ ref: `issue:${issue.id}`, title: `${issue.key} ${issue.title}`, hint: statusLabel(issue.status), icon: 'issues', faded: !isOpen(issue.status) })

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
  useBadge: () => useIssues((s) => s.issues.filter((issue) => isOpen(issue.status) && issue.status !== 'backlog').length),
  commands,
  onKey
}

export default module
