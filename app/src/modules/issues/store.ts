import type { ReactNode } from 'react'
import { create } from 'zustand'
import { links, useMentions } from '../../shell/links'
import { fail, toast } from '../../shell/store'
import { api, type Cycle, type Issue, type IssuePatch, type Label, type NewIssue, type Project, type Status } from './api'
import { isOpen } from './meta'

export type Scope =
  | { kind: 'all' | 'active' | 'backlog' }
  | { kind: 'project'; id: number }
  | { kind: 'cycle'; id: number }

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
}

/** What the new-issue dialog holds. It outlives the dialog, so closing by accident loses nothing. */
export interface Draft {
  projectId: number | null
  title: string
  description: string
  status: Status
  priority: number
  labels: number[]
  cycleId: number | null
  due: string | null
  /** Something in another module the new issue is being made from, and gets linked to. */
  from: string | null
}

interface Filters {
  priorities: number[]
  labels: number[]
}

interface IssuesState {
  loaded: boolean
  projects: Project[]
  labels: Label[]
  cycles: Cycle[]
  issues: Issue[]

  scope: Scope
  layout: 'list' | 'board'
  showClosed: boolean
  query: string
  filters: Filters
  focused: number | null
  open: number | null
  composing: boolean
  draft: Draft
  picker: PickerRequest | null
  projectDialog: { project: Project | null } | null
  cycleDialog: { projectId: number; cycle: Cycle | null } | null

  load(): Promise<void>
  setScope(scope: Scope): void
  setLayout(layout: 'list' | 'board'): void
  setShowClosed(show: boolean): void
  setQuery(query: string): void
  toggleFilter(kind: keyof Filters, id: number): void
  clearFilters(): void
  focus(id: number | null): void
  openIssue(id: number | null): void
  compose(seed?: Partial<Draft>): void
  closeComposer(): void
  setDraft(patch: Partial<Draft>): void
  submitDraft(): Promise<void>
  patch(id: number, patch: IssuePatch): Promise<void>
  remove(id: number): Promise<void>
  setPicker(picker: PickerRequest | null): void
  setProjectDialog(dialog: IssuesState['projectDialog']): void
  setCycleDialog(dialog: IssuesState['cycleDialog']): void
  saveProject(project: Project | null, name: string, key: string, color: string): Promise<void>
  deleteProject(id: number): Promise<void>
  saveCycle(projectId: number, cycle: Cycle | null, name: string, starts: string, ends: string): Promise<void>
  deleteCycle(id: number): Promise<void>
  createLabel(name: string, color: string): Promise<Label | null>
  saveLabel(label: Label): Promise<void>
  deleteLabel(id: number): Promise<void>
}

const VIEW_KEY = 'voxbase.issues.view'

interface SavedView {
  scope: Scope
  layout: 'list' | 'board'
  showClosed: boolean
}

function savedView(): SavedView {
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null')
    if (saved?.scope?.kind) return { scope: saved.scope, layout: saved.layout === 'board' ? 'board' : 'list', showClosed: !!saved.showClosed }
  } catch {
    // A damaged entry falls back to the default view.
  }
  return { scope: { kind: 'all' }, layout: 'list', showClosed: false }
}

const emptyDraft = (): Draft => ({ projectId: null, title: '', description: '', status: 'backlog', priority: 0, labels: [], cycleId: null, due: null, from: null })

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })

export const useIssues = create<IssuesState>((set, get) => {
  const persist = () => {
    const { scope, layout, showClosed } = get()
    localStorage.setItem(VIEW_KEY, JSON.stringify({ scope, layout, showClosed }))
  }
  const replace = (issue: Issue) => set((state) => ({ issues: state.issues.map((other) => (other.id === issue.id ? issue : other)) }))

  return {
    loaded: false,
    projects: [],
    labels: [],
    cycles: [],
    issues: [],
    ...savedView(),
    query: '',
    filters: { priorities: [], labels: [] },
    focused: null,
    open: null,
    composing: false,
    draft: emptyDraft(),
    picker: null,
    projectDialog: null,
    cycleDialog: null,

    load: async () => {
      try {
        const snapshot = await api.snapshot()
        set({ ...snapshot, loaded: true })
        useMentions.getState().setIssueKeys(snapshot.projects.map((project) => project.key))
        // A saved view may point at a project or cycle that has since been deleted.
        const { scope } = get()
        const gone =
          (scope.kind === 'project' && !snapshot.projects.some((project) => project.id === scope.id)) ||
          (scope.kind === 'cycle' && !snapshot.cycles.some((cycle) => cycle.id === scope.id))
        if (gone) get().setScope({ kind: 'all' })
      } catch (error) {
        set({ loaded: true })
        fail(error)
      }
    },

    setScope: (scope) => {
      set({ scope, open: null, focused: null })
      persist()
    },
    setLayout: (layout) => {
      set({ layout })
      persist()
    },
    setShowClosed: (showClosed) => {
      set({ showClosed })
      persist()
    },
    setQuery: (query) => set({ query }),
    toggleFilter: (kind, id) =>
      set((state) => {
        const current = state.filters[kind]
        return { filters: { ...state.filters, [kind]: current.includes(id) ? current.filter((other) => other !== id) : [...current, id] } }
      }),
    clearFilters: () => set({ filters: { priorities: [], labels: [] }, query: '' }),
    focus: (focused) => set({ focused }),
    openIssue: (open) => set(open === null ? { open } : { open, focused: open }),

    compose: (seed) => {
      const { scope, cycles, projects, draft } = get()
      // Start in the project or cycle being looked at; otherwise keep the project used last.
      const cycle = scope.kind === 'cycle' ? cycles.find((entry) => entry.id === scope.id) : undefined
      const projectId = cycle?.projectId ?? (scope.kind === 'project' ? scope.id : (draft.projectId ?? projects[0]?.id ?? null))
      const status: Status = scope.kind === 'active' ? 'todo' : draft.status
      set({ composing: true, draft: { ...draft, status, projectId, cycleId: cycle?.id ?? (draft.projectId === projectId ? draft.cycleId : null), ...seed } })
    },
    closeComposer: () => set({ composing: false }),
    setDraft: (patch) => set((state) => ({ draft: { ...state.draft, ...patch } })),
    submitDraft: async () => {
      const { draft } = get()
      if (draft.projectId === null || !draft.title.trim()) return
      const { from, ...fields } = draft
      const issue: NewIssue = { ...fields, projectId: draft.projectId }
      try {
        const created = await api.create(issue)
        if (from) await links.add(`issue:${created.id}`, from)
        set((state) => ({
          issues: [created, ...state.issues],
          composing: false,
          focused: created.id,
          // The next issue most likely goes to the same place.
          draft: { ...emptyDraft(), projectId: draft.projectId, status: draft.status, cycleId: draft.cycleId }
        }))
        toast('ok', `Created ${created.key}`, { label: 'Open', run: () => get().openIssue(created.id) })
      } catch (error) {
        fail(error)
      }
    },

    patch: async (id, patch) => {
      const before = get().issues.find((issue) => issue.id === id)
      if (!before) return
      // Show the change at once; the reply replaces it with what was stored.
      replace({ ...before, ...patch } as Issue)
      try {
        replace(await api.update(id, patch))
      } catch (error) {
        replace(before)
        fail(error)
      }
    },
    remove: async (id) => {
      try {
        await api.remove(id)
        set((state) => ({
          issues: state.issues.filter((issue) => issue.id !== id),
          open: state.open === id ? null : state.open,
          focused: state.focused === id ? null : state.focused
        }))
      } catch (error) {
        fail(error)
      }
    },

    setPicker: (picker) => set({ picker }),
    setProjectDialog: (projectDialog) => set({ projectDialog }),
    setCycleDialog: (cycleDialog) => set({ cycleDialog }),

    saveProject: async (project, name, key, color) => {
      try {
        if (project) {
          const saved = await api.updateProject({ id: project.id, name, color, description: project.description })
          set((state) => ({ projects: state.projects.map((other) => (other.id === saved.id ? saved : other)).sort(byName), projectDialog: null }))
        } else {
          const created = await api.createProject(name, key, color)
          set((state) => ({ projects: [...state.projects, created].sort(byName), projectDialog: null }))
          useMentions.getState().setIssueKeys(get().projects.map((entry) => entry.key))
          get().setScope({ kind: 'project', id: created.id })
        }
      } catch (error) {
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
    deleteLabel: async (id) => {
      try {
        await api.deleteLabel(id)
        set((state) => ({
          labels: state.labels.filter((label) => label.id !== id),
          issues: state.issues.map((issue) => (issue.labels.includes(id) ? { ...issue, labels: issue.labels.filter((label) => label !== id) } : issue)),
          filters: { ...state.filters, labels: state.filters.labels.filter((label) => label !== id) }
        }))
      } catch (error) {
        fail(error)
      }
    }
  }
})

/** The issues the current view shows, before grouping. */
export function visibleIssues(state: Pick<IssuesState, 'issues' | 'scope' | 'showClosed' | 'query' | 'filters'>): Issue[] {
  const { scope, filters, showClosed } = state
  const words = state.query.toLowerCase().split(/\s+/).filter(Boolean)
  return state.issues.filter((issue) => {
    if (scope.kind === 'active' && !['todo', 'in_progress', 'in_review'].includes(issue.status)) return false
    if (scope.kind === 'backlog' && issue.status !== 'backlog') return false
    if (scope.kind === 'project' && issue.projectId !== scope.id) return false
    if (scope.kind === 'cycle' && issue.cycleId !== scope.id) return false
    if (!showClosed && scope.kind !== 'active' && scope.kind !== 'backlog' && !isOpen(issue.status)) return false
    if (filters.priorities.length && !filters.priorities.includes(issue.priority)) return false
    if (filters.labels.length && !filters.labels.some((label) => issue.labels.includes(label))) return false
    const text = `${issue.key} ${issue.title}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/** Urgent first and no priority last, then by position. */
export function byPriority(a: Issue, b: Issue): number {
  const rank = (issue: Issue) => (issue.priority === 0 ? 5 : issue.priority)
  return rank(a) - rank(b) || a.sort - b.sort
}
