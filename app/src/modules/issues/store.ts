import type { ReactNode } from 'react'
import { create } from 'zustand'
import { links, useMentions } from '../../shell/links'
import { fail, toast } from '../../shell/store'
import {
  api,
  type Cycle,
  type Health,
  type Issue,
  type IssuePatch,
  type Kind,
  type Label,
  type Milestone,
  type NewIssue,
  type Project,
  type ProjectPatch,
  type ProjectUpdate,
  type Relation,
  type RelationKind,
  type SavedView,
  type StatusDef,
  type Template,
  type TemplateInput,
  type Upkeep
} from './api'
import { DEFAULT_DISPLAY, group, readDisplay, type Display, type Group } from './display'
import { passes, prune, readConditions, type Condition, type Context, type Field } from './conditions'
import { isOpen, statusesOf, today } from './meta'

/** A place that lists issues on its own terms. */
export type BaseScope = { kind: 'all' | 'active' | 'backlog' | 'archive' } | { kind: 'project'; id: number } | { kind: 'cycle'; id: number }

/** What the main area is showing: a list of issues, a saved view of one, or the roadmap. */
export type Scope = BaseScope | { kind: 'view'; id: number } | { kind: 'roadmap' }

export type Layout = 'list' | 'board' | 'insights'

/** What a saved view remembers. */
export interface ViewData {
  base: BaseScope
  conditions: Condition[]
  display: Display
  layout: Layout
}

export interface PickerOption {
  id: number | string | null
  label: string
  icon?: ReactNode
  hint?: string
}

export interface PickerRequest {
  x: number
  y: number
  placeholder: string
  options: PickerOption[]
  selected: (number | string | null)[]
  /** With `multi`, picking toggles and the list stays open. */
  multi?: boolean
  onPick(id: number | string | null, selected: boolean): void
  /** Offers "Create …" for text that matches nothing. */
  onCreate?(text: string): void
  /** What that offer says in place of "Create …", or null when the text can't be used. */
  createLabel?(text: string): string | null
}

/** What the new-issue dialog holds. It outlives the dialog, so closing by accident loses nothing. */
export interface Draft {
  projectId: number | null
  title: string
  description: string
  /** A status key, or null for wherever the project's new issues start. */
  status: string | null
  priority: number
  labels: number[]
  cycleId: number | null
  milestoneId: number | null
  parentId: number | null
  estimate: number | null
  due: string | null
  /** Something in another module the new issue is being made from, and gets linked to. */
  from: string | null
}

interface IssuesState {
  loaded: boolean
  projects: Project[]
  labels: Label[]
  cycles: Cycle[]
  issues: Issue[]
  statuses: StatusDef[]
  milestones: Milestone[]
  relations: Relation[]
  templates: Template[]
  views: SavedView[]
  favourites: string[]
  updates: ProjectUpdate[]

  scope: Scope
  /** For a project: its issues, or its overview page. */
  tab: 'issues' | 'overview'
  layout: Layout
  display: Display
  conditions: Condition[]
  query: string
  focused: number | null
  /** Issues ticked for a change made to all of them at once. */
  selected: number[]
  /** The issue shown beside the list without leaving it. */
  peek: number | null
  open: number | null
  composing: boolean
  draft: Draft
  picker: PickerRequest | null
  projectDialog: { project: Project | null } | null
  cycleDialog: { projectId: number; cycle: Cycle | null } | null
  templatesOpen: boolean

  load(): Promise<void>
  setScope(scope: Scope): void
  setTab(tab: IssuesState['tab']): void
  setLayout(layout: Layout): void
  setDisplay(change: Partial<Display>): void
  setQuery(query: string): void
  /** Adds a value to the condition on `field`, or takes it away when it is already there. */
  toggleCondition(field: Field, value: string | number): void
  setCondition(index: number, change: Partial<Condition> | null): void
  clearFilters(): void
  focus(id: number | null): void
  openIssue(id: number | null): void
  setPeek(id: number | null): void
  select(ids: number[]): void
  toggleSelected(id: number): void
  compose(seed?: Partial<Draft>): void
  closeComposer(): void
  setDraft(patch: Partial<Draft>): void
  submitDraft(): Promise<void>
  useTemplate(template: Template): void
  create(issue: NewIssue): Promise<Issue | null>
  patch(id: number, patch: IssuePatch): Promise<void>
  patchMany(ids: number[], patch: IssuePatch): Promise<void>
  remove(id: number): Promise<void>
  removeMany(ids: number[]): Promise<void>
  setPicker(picker: PickerRequest | null): void
  setProjectDialog(dialog: IssuesState['projectDialog']): void
  setCycleDialog(dialog: IssuesState['cycleDialog']): void
  setTemplatesOpen(open: boolean): void
  saveProject(project: Project | null, name: string, key: string, color: string): Promise<void>
  patchProject(id: number, patch: ProjectPatch): Promise<void>
  deleteProject(id: number): Promise<void>
  saveCycle(projectId: number, cycle: Cycle | null, name: string, starts: string, ends: string): Promise<void>
  deleteCycle(id: number): Promise<void>
  createLabel(name: string, color: string): Promise<Label | null>
  saveLabel(label: Label): Promise<void>
  deleteLabel(id: number): Promise<void>
  createStatus(projectId: number, name: string, kind: Kind): Promise<void>
  saveStatus(status: StatusDef): Promise<void>
  moveStatus(id: number, by: -1 | 1): Promise<void>
  deleteStatus(id: number): Promise<void>
  saveMilestone(milestone: { id?: number; projectId: number; name: string; target: string | null }): Promise<void>
  deleteMilestone(id: number): Promise<void>
  relate(issueId: number, otherId: number, kind: RelationKind): Promise<void>
  unrelate(id: number): Promise<void>
  saveTemplate(template: TemplateInput): Promise<Template | null>
  deleteTemplate(id: number): Promise<void>
  /** Saves what is on screen as a view: a new one called `name`, or over the saved view being shown. */
  saveView(name?: string): Promise<void>
  renameView(id: number, name: string): Promise<void>
  deleteView(id: number): Promise<void>
  toggleFavourite(target: string): Promise<void>
  addUpdate(projectId: number, health: Health, body: string): Promise<void>
  deleteUpdate(id: number): Promise<void>
}

const VIEW_KEY = 'voxbase.issues.view'
const SETTINGS_KEY = 'voxbase.issues.settings'

interface Settings {
  layout: Layout
  display: Display
}

const LAYOUTS: Layout[] = ['list', 'board', 'insights']
const readLayout = (raw: unknown): Layout => (LAYOUTS.includes(raw as Layout) ? (raw as Layout) : 'list')

const scopeKey = (scope: Scope) => ('id' in scope ? `${scope.kind}:${scope.id}` : scope.kind)

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    // A damaged entry falls back to the defaults.
    return null
  }
}

/** Each place keeps its own layout and display options. */
function settingsFor(scope: Scope): Settings {
  const all = (readJson(SETTINGS_KEY) ?? {}) as Record<string, Partial<Settings>>
  const saved = all[scopeKey(scope)]
  return { layout: readLayout(saved?.layout), display: readDisplay(saved?.display) }
}

function lastScope(): Scope {
  const saved = readJson(VIEW_KEY) as { scope?: Scope } | null
  return saved?.scope?.kind ? saved.scope : { kind: 'all' }
}

export function readViewData(raw: unknown): ViewData {
  const saved = (raw ?? {}) as Partial<ViewData>
  const base = saved.base && ['all', 'active', 'backlog', 'archive', 'project', 'cycle'].includes(saved.base.kind) ? saved.base : ({ kind: 'all' } as const)
  return { base, conditions: readConditions(saved.conditions), display: readDisplay(saved.display), layout: readLayout(saved.layout) }
}

const emptyDraft = (): Draft => ({ projectId: null, title: '', description: '', status: null, priority: 0, labels: [], cycleId: null, milestoneId: null, parentId: null, estimate: null, due: null, from: null })

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

/** What the tracker did on its own, in a sentence, or nothing when it did nothing. */
function upkeepNote(upkeep: Upkeep | null): string | null {
  if (!upkeep) return null
  const parts = [
    upkeep.created > 0 && `created ${plural(upkeep.created, 'repeating issue')}`,
    upkeep.rolled > 0 && `moved ${plural(upkeep.rolled, 'unfinished issue')} to the next cycle`,
    upkeep.closed > 0 && `cancelled ${plural(upkeep.closed, 'stale issue')}`,
    upkeep.archived > 0 && `archived ${plural(upkeep.archived, 'closed issue')}`
  ].filter(Boolean) as string[]
  if (parts.length === 0) return null
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]
  return `Issues ${text}.`
}

export const useIssues = create<IssuesState>((set, get) => {
  /** Remembers where the user is, and how that place is laid out. A saved view keeps its own in the database. */
  const persist = () => {
    const { scope, layout, display } = get()
    localStorage.setItem(VIEW_KEY, JSON.stringify({ scope }))
    if (scope.kind === 'view') return
    const all = (readJson(SETTINGS_KEY) ?? {}) as Record<string, Settings>
    all[scopeKey(scope)] = { layout, display }
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(all))
  }
  const replace = (...changed: Issue[]) =>
    set((state) => ({ issues: state.issues.map((other) => changed.find((issue) => issue.id === other.id) ?? other) }))
  /** Runs a change that the snapshot is then read again for. */
  const then = async (change: Promise<unknown>) => {
    try {
      await change
      await get().load()
    } catch (error) {
      fail(error)
    }
  }
  /** The layout, display and filters that go with a place. */
  const arrive = (scope: Scope): Pick<IssuesState, 'layout' | 'display' | 'conditions'> => {
    if (scope.kind === 'view') {
      const view = get().views.find((entry) => entry.id === scope.id)
      const data = readViewData(view?.data)
      return { layout: data.layout, display: data.display, conditions: data.conditions }
    }
    return { ...settingsFor(scope), conditions: [] }
  }

  const start = lastScope()

  return {
    loaded: false,
    projects: [],
    labels: [],
    cycles: [],
    issues: [],
    statuses: [],
    milestones: [],
    relations: [],
    templates: [],
    views: [],
    favourites: [],
    updates: [],
    scope: start,
    tab: 'issues',
    ...settingsFor(start),
    conditions: [],
    query: '',
    focused: null,
    selected: [],
    peek: null,
    open: null,
    composing: false,
    draft: emptyDraft(),
    picker: null,
    projectDialog: null,
    cycleDialog: null,
    templatesOpen: false,

    load: async () => {
      try {
        const first = !get().loaded
        const { upkeep, ...snapshot } = await api.snapshot(today())
        set({ ...snapshot, loaded: true })
        useMentions.getState().setIssueKeys(snapshot.projects.map((project) => project.key))
        const note = upkeepNote(upkeep)
        if (note) toast('info', note)
        // The place last looked at may have been deleted since.
        const { scope } = get()
        const gone =
          (scope.kind === 'project' && !snapshot.projects.some((project) => project.id === scope.id)) ||
          (scope.kind === 'cycle' && !snapshot.cycles.some((cycle) => cycle.id === scope.id)) ||
          (scope.kind === 'view' && !snapshot.views.some((view) => view.id === scope.id))
        if (gone) get().setScope({ kind: 'all' })
        // A saved view's own settings are only known once the views have loaded.
        else if (first && scope.kind === 'view') set(arrive(scope))
        // Filters may name things that have gone.
        const { conditions, selected } = get()
        const pruned = prune(conditions, contextOf(get()))
        if (JSON.stringify(pruned) !== JSON.stringify(conditions)) set({ conditions: pruned })
        if (selected.some((id) => !snapshot.issues.some((issue) => issue.id === id))) set({ selected: selected.filter((id) => snapshot.issues.some((issue) => issue.id === id)) })
      } catch (error) {
        set({ loaded: true })
        fail(error)
      }
    },

    setScope: (scope) => {
      set({ scope, tab: 'issues', open: null, focused: null, selected: [], peek: null, query: '', ...arrive(scope) })
      persist()
    },
    setTab: (tab) => set({ tab, selected: [], peek: null }),
    setLayout: (layout) => {
      set({ layout, selected: [], peek: null })
      persist()
    },
    setDisplay: (change) => {
      set((state) => ({ display: { ...state.display, ...change } }))
      persist()
    },
    setQuery: (query) => set({ query }),
    toggleCondition: (field, value) =>
      set((state) => {
        const at = state.conditions.findIndex((condition) => condition.field === field)
        if (at < 0) return { conditions: [...state.conditions, { field, not: false, values: [value] }] }
        const current = state.conditions[at]
        const values = current.values.includes(value) ? current.values.filter((other) => other !== value) : [...current.values, value]
        const conditions = values.length ? state.conditions.map((condition, index) => (index === at ? { ...condition, values } : condition)) : state.conditions.filter((_, index) => index !== at)
        return { conditions }
      }),
    setCondition: (index, change) =>
      set((state) => ({
        conditions: change === null ? state.conditions.filter((_, at) => at !== index) : state.conditions.map((condition, at) => (at === index ? { ...condition, ...change } : condition))
      })),
    clearFilters: () => set({ conditions: [], query: '' }),
    focus: (focused) => set({ focused }),
    openIssue: (open) => set(open === null ? { open } : { open, focused: open, peek: null, selected: [] }),
    setPeek: (peek) => set(peek === null ? { peek } : { peek, focused: peek }),
    select: (selected) => set({ selected }),
    toggleSelected: (id) => set((state) => ({ selected: state.selected.includes(id) ? state.selected.filter((other) => other !== id) : [...state.selected, id] })),

    compose: (seed) => {
      const state = get()
      const { cycles, projects, draft } = state
      const scope = baseOf(state)
      // Start in the project or cycle being looked at; otherwise keep the project used last.
      const cycle = scope.kind === 'cycle' ? cycles.find((entry) => entry.id === scope.id) : undefined
      const kept = draft.projectId !== null && projects.some((project) => project.id === draft.projectId) ? draft.projectId : null
      const projectId = seed?.projectId ?? cycle?.projectId ?? (scope.kind === 'project' ? scope.id : (kept ?? projects[0]?.id ?? null))
      const same = draft.projectId === projectId
      const own = projectId === null ? [] : statusesOf(state.statuses, projectId)
      // In the active view a new issue should show there, so it starts as the first unstarted status.
      const status = scope.kind === 'active' ? (own.find((entry) => entry.kind === 'unstarted')?.key ?? null) : same && own.some((entry) => entry.key === draft.status) ? draft.status : null
      set({
        composing: true,
        draft: { ...draft, status, projectId, cycleId: cycle?.id ?? (same ? draft.cycleId : null), milestoneId: same ? draft.milestoneId : null, parentId: null, ...seed }
      })
    },
    closeComposer: () => set({ composing: false }),
    setDraft: (patch) => set((state) => ({ draft: { ...state.draft, ...patch } })),
    submitDraft: async () => {
      const { draft } = get()
      if (draft.projectId === null || !draft.title.trim()) return
      const { from, status, ...fields } = draft
      const created = await get().create({ ...fields, projectId: draft.projectId, ...(status ? { status } : {}) })
      if (!created) return
      if (from) await links.add(`issue:${created.id}`, from).catch(fail)
      set({
        composing: false,
        focused: created.id,
        // The next issue most likely goes to the same place.
        draft: { ...emptyDraft(), projectId: draft.projectId, status: draft.status, cycleId: draft.cycleId, milestoneId: draft.milestoneId }
      })
      toast('ok', `Created ${created.key}`, { label: 'Open', run: () => get().openIssue(created.id) })
    },
    useTemplate: (template) => {
      const state = get()
      const projectId = template.projectId ?? state.draft.projectId
      const own = projectId === null ? [] : statusesOf(state.statuses, projectId)
      const data = template.data ?? {}
      get().setDraft({
        projectId,
        title: data.title ?? '',
        description: data.description ?? '',
        priority: data.priority ?? 0,
        estimate: data.estimate ?? null,
        labels: (data.labels ?? []).filter((id) => state.labels.some((label) => label.id === id)),
        // A status only carries over to a project that has it.
        status: own.some((entry) => entry.key === data.status) ? (data.status ?? null) : null
      })
    },
    create: async (issue) => {
      try {
        const created = await api.create(issue)
        set((state) => ({ issues: [created, ...state.issues] }))
        return created
      } catch (error) {
        fail(error)
        return null
      }
    },

    patch: async (id, patch) => {
      const before = get().issues.find((issue) => issue.id === id)
      if (!before) return
      // Show the change at once; the reply replaces it with what was stored.
      const { archived, ...fields } = patch
      const kind = patch.status === undefined ? before.statusKind : (get().statuses.find((status) => status.projectId === before.projectId && status.key === patch.status)?.kind ?? before.statusKind)
      replace({ ...before, ...fields, statusKind: kind, archived: archived === undefined ? before.archived : archived ? Date.now() : null })
      try {
        replace(await api.update(id, patch))
      } catch (error) {
        replace(before)
        fail(error)
      }
    },
    patchMany: async (ids, patch) => {
      if (ids.length === 0) return
      try {
        replace(...(await api.updateMany(ids, patch)))
        // Archiving, restoring or moving takes the issues out of what is ticked on screen.
        if (patch.archived !== undefined || patch.projectId !== undefined) set({ selected: [] })
      } catch (error) {
        fail(error)
      }
    },
    remove: async (id) => get().removeMany([id]),
    removeMany: async (ids) => {
      try {
        for (const id of ids) await api.remove(id)
      } catch (error) {
        fail(error)
      }
      // Deleting an issue also drops its relations and frees its sub-issues, so read everything again.
      set((state) => ({
        open: state.open !== null && ids.includes(state.open) ? null : state.open,
        peek: state.peek !== null && ids.includes(state.peek) ? null : state.peek,
        focused: state.focused !== null && ids.includes(state.focused) ? null : state.focused,
        selected: state.selected.filter((id) => !ids.includes(id))
      }))
      await get().load()
    },

    setPicker: (picker) => set({ picker }),
    setProjectDialog: (projectDialog) => set({ projectDialog }),
    setCycleDialog: (cycleDialog) => set({ cycleDialog }),
    setTemplatesOpen: (templatesOpen) => set({ templatesOpen }),

    saveProject: async (project, name, key, color) => {
      try {
        if (project) {
          await api.updateProject(project.id, { name, color })
          set({ projectDialog: null })
          await get().load()
        } else {
          const created = await api.createProject(name, key, color)
          set({ projectDialog: null })
          await get().load()
          get().setScope({ kind: 'project', id: created.id })
        }
      } catch (error) {
        fail(error)
      }
    },
    patchProject: async (id, patch) => {
      const before = get().projects
      set({ projects: before.map((project) => (project.id === id ? { ...project, ...patch } : project)) })
      try {
        const saved = await api.updateProject(id, patch)
        set((state) => ({ projects: state.projects.map((project) => (project.id === id ? saved : project)).sort(byName) }))
      } catch (error) {
        set({ projects: before })
        fail(error)
      }
    },
    deleteProject: async (id) => {
      try {
        await api.deleteProject(id)
        const { scope, draft } = get()
        if (draft.projectId === id) set({ draft: emptyDraft() })
        if (scope.kind !== 'all') get().setScope({ kind: 'all' })
        await get().load()
      } catch (error) {
        fail(error)
      }
    },

    saveCycle: async (projectId, cycle, name, starts, ends) => {
      try {
        if (cycle) {
          const saved = await api.updateCycle({ id: cycle.id, name, starts, ends })
          set((state) => ({ cycles: state.cycles.map((other) => (other.id === saved.id ? saved : other)), cycleDialog: null }))
        } else {
          const created = await api.createCycle(projectId, name, starts, ends)
          set((state) => ({ cycles: [...state.cycles, created].sort((a, b) => a.starts.localeCompare(b.starts)), cycleDialog: null }))
          get().setScope({ kind: 'cycle', id: created.id })
        }
      } catch (error) {
        fail(error)
      }
    },
    deleteCycle: async (id) => {
      try {
        const cycle = get().cycles.find((entry) => entry.id === id)
        await api.deleteCycle(id)
        const { scope } = get()
        if (scope.kind === 'cycle' && scope.id === id && cycle) get().setScope({ kind: 'project', id: cycle.projectId })
        await get().load()
      } catch (error) {
        fail(error)
      }
    },

    createLabel: async (name, color) => {
      try {
        const label = await api.createLabel(name, color)
        set((state) => ({ labels: [...state.labels, label].sort(byName) }))
        return label
      } catch (error) {
        fail(error)
        return null
      }
    },
    saveLabel: async (label) => {
      try {
        const saved = await api.updateLabel(label)
        set((state) => ({ labels: state.labels.map((other) => (other.id === saved.id ? saved : other)).sort(byName) }))
      } catch (error) {
        fail(error)
      }
    },
    deleteLabel: (id) => then(api.deleteLabel(id)),

    createStatus: (projectId, name, kind) => then(api.createStatus(projectId, name, kind, '')),
    saveStatus: (status) => then(api.updateStatus(status.id, status.name, status.color)),
    moveStatus: (id, by) => then(api.moveStatus(id, by)),
    deleteStatus: (id) => then(api.deleteStatus(id)),
    saveMilestone: (milestone) => then(api.saveMilestone(milestone)),
    deleteMilestone: (id) => then(api.deleteMilestone(id)),

    relate: async (issueId, otherId, kind) => {
      try {
        const { relation, issue } = await api.addRelation(issueId, otherId, kind)
        set((state) => ({ relations: [...state.relations.filter((other) => other.id !== relation.id), relation] }))
        if (issue) replace(issue)
      } catch (error) {
        fail(error)
      }
    },
    unrelate: async (id) => {
      try {
        await api.removeRelation(id)
        set((state) => ({ relations: state.relations.filter((relation) => relation.id !== id) }))
      } catch (error) {
        fail(error)
      }
    },

    saveTemplate: async (template) => {
      try {
        const saved = await api.saveTemplate(template)
        set((state) => ({ templates: [...state.templates.filter((other) => other.id !== saved.id), saved].sort(byName) }))
        return saved
      } catch (error) {
        fail(error)
        return null
      }
    },
    deleteTemplate: async (id) => {
      try {
        await api.deleteTemplate(id)
        set((state) => ({ templates: state.templates.filter((template) => template.id !== id) }))
      } catch (error) {
        fail(error)
      }
    },

    saveView: async (name) => {
      const state = get()
      const data: ViewData = { base: baseOf(state), conditions: state.conditions, display: state.display, layout: state.layout }
      const current = state.scope.kind === 'view' ? state.views.find((view) => view.id === (state.scope as { id: number }).id) : undefined
      try {
        const saved = await api.saveView(name === undefined && current ? { id: current.id, name: current.name, data } : { name: name ?? 'Untitled view', data })
        set((now) => ({ views: [...now.views.filter((view) => view.id !== saved.id), saved].sort((a, b) => a.position - b.position), scope: { kind: 'view', id: saved.id } }))
        persist()
        toast('ok', current && name === undefined ? `Saved ${saved.name}` : `Saved the view ${saved.name}`)
      } catch (error) {
        fail(error)
      }
    },
    renameView: async (id, name) => {
      const view = get().views.find((entry) => entry.id === id)
      if (!view) return
      try {
        const saved = await api.saveView({ id, name, data: view.data })
        set((state) => ({ views: state.views.map((other) => (other.id === id ? saved : other)) }))
      } catch (error) {
        fail(error)
      }
    },
    deleteView: async (id) => {
      try {
        await api.deleteView(id)
        const { scope } = get()
        if (scope.kind === 'view' && scope.id === id) get().setScope({ kind: 'all' })
        await get().load()
      } catch (error) {
        fail(error)
      }
    },

    toggleFavourite: async (target) => {
      const before = get().favourites
      const on = !before.includes(target)
      set({ favourites: on ? [...before, target] : before.filter((other) => other !== target) })
      try {
        await api.setFavourite(target, on)
      } catch (error) {
        set({ favourites: before })
        fail(error)
      }
    },

    addUpdate: async (projectId, health, body) => {
      try {
        const update = await api.addProjectUpdate(projectId, health, body)
        set((state) => ({ updates: [update, ...state.updates] }))
      } catch (error) {
        fail(error)
      }
    },
    deleteUpdate: async (id) => {
      try {
        await api.deleteProjectUpdate(id)
        set((state) => ({ updates: state.updates.filter((update) => update.id !== id) }))
      } catch (error) {
        fail(error)
      }
    }
  }
})

type Data = Pick<IssuesState, 'issues' | 'projects' | 'statuses' | 'labels' | 'cycles' | 'milestones' | 'relations'>

/** What the filters and the grouping look things up in. */
export function contextOf(state: Data): Context {
  return { issues: state.issues, projects: state.projects, statuses: state.statuses, labels: state.labels, cycles: state.cycles, milestones: state.milestones, relations: state.relations }
}

/** The list a scope is built on: itself, or for a saved view the place it was saved from. */
export function baseOf(state: Pick<IssuesState, 'scope' | 'views'>): BaseScope {
  const { scope } = state
  if (scope.kind === 'roadmap') return { kind: 'all' }
  if (scope.kind !== 'view') return scope
  return readViewData(state.views.find((view) => view.id === scope.id)?.data).base
}

/** The one project a scope is about, when there is one. */
export function projectOf(state: Pick<IssuesState, 'scope' | 'views' | 'cycles'>): number | null {
  const base = baseOf(state)
  if (base.kind === 'project') return base.id
  if (base.kind === 'cycle') return state.cycles.find((cycle) => cycle.id === base.id)?.projectId ?? null
  return null
}

/** Whether a scope shows closed issues only when asked to. The active, backlog and archive lists decide for themselves. */
export const closable = (base: BaseScope) => base.kind === 'all' || base.kind === 'project' || base.kind === 'cycle'

type Shown = Data & Pick<IssuesState, 'scope' | 'views' | 'display' | 'conditions' | 'query'>

/** The issues the current view shows, before grouping. */
export function visibleIssues(state: Shown): Issue[] {
  const base = baseOf(state)
  const context = contextOf(state)
  const { display, conditions } = state
  const words = state.query.toLowerCase().split(/\s+/).filter(Boolean)
  // Asking for closed issues by name shows them whatever the display option says.
  const asksForClosed = conditions.some((condition) => !condition.not && (condition.field === 'completed' || (condition.field === 'kind' && condition.values.some((value) => value === 'completed' || value === 'cancelled'))))
  return state.issues.filter((issue) => {
    if ((issue.archived !== null) !== (base.kind === 'archive')) return false
    if (base.kind === 'active' && issue.statusKind !== 'unstarted' && issue.statusKind !== 'started') return false
    if (base.kind === 'backlog' && issue.statusKind !== 'backlog') return false
    if (base.kind === 'project' && issue.projectId !== base.id) return false
    if (base.kind === 'cycle' && issue.cycleId !== base.id) return false
    if (closable(base) && !display.showClosed && !asksForClosed && !isOpen(issue)) return false
    if (!display.showSubIssues && issue.parentId !== null) return false
    if (!passes(issue, conditions, context)) return false
    const text = `${issue.key} ${issue.title}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/** The current view's issues in their groups, as the list and the board show them. */
export function groupsOf(state: Shown): Group[] {
  return group(visibleIssues(state), state.display, contextOf(state), projectOf(state))
}

/** Whether the filters on screen differ from the saved view being shown. */
export function viewChanged(state: Pick<IssuesState, 'scope' | 'views' | 'conditions' | 'display' | 'layout'>): boolean {
  if (state.scope.kind !== 'view') return false
  const id = state.scope.id
  const saved = readViewData(state.views.find((view) => view.id === id)?.data)
  return JSON.stringify([saved.conditions, saved.display, saved.layout]) !== JSON.stringify([state.conditions, state.display, state.layout])
}

export { DEFAULT_DISPLAY }
