import { call } from '../../lib/backend'

/** What a status means, whatever a project calls it. `completed` and `cancelled` close an issue. */
export type Kind = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled'

export type ProjectState = 'backlog' | 'planned' | 'started' | 'paused' | 'completed' | 'cancelled'

export interface Project {
  id: number
  key: string
  name: string
  color: string
  description: string
  created: number
  state: ProjectState
  /** `YYYY-MM-DD`, as is every other date here. */
  starts: string | null
  target: string | null
  /** Open issues untouched for this many days are cancelled. 0 is never. */
  autoCloseDays: number
  /** Closed issues are archived this many days after closing. 0 is never. */
  autoArchiveDays: number
}

/** One step of a project's workflow. */
export interface StatusDef {
  id: number
  projectId: number
  /** What an issue's `status` holds. It stays when the status is renamed. */
  key: string
  name: string
  kind: Kind
  /** Empty for the colour its kind has. */
  color: string
  position: number
}

export interface Label {
  id: number
  name: string
  color: string
}

export interface Cycle {
  id: number
  projectId: number
  number: number
  name: string
  starts: string
  ends: string
}

export interface Milestone {
  id: number
  projectId: number
  name: string
  target: string | null
  position: number
}

export interface Issue {
  id: number
  projectId: number
  number: number
  key: string
  title: string
  description: string
  /** The key of one of the project's statuses. */
  status: string
  statusKind: Kind
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority: number
  estimate: number | null
  due: string | null
  cycleId: number | null
  parentId: number | null
  milestoneId: number | null
  labels: number[]
  sort: number
  created: number
  updated: number
  completed: number | null
  /** When it was archived. Archived issues only show in the archive. */
  archived: number | null
}

/** `blocks`: the issue blocks the other. `duplicate`: the issue repeats the other. */
export type RelationKind = 'blocks' | 'related' | 'duplicate'

export interface Relation {
  id: number
  issueId: number
  otherId: number
  kind: RelationKind
}

/** The fields a template fills in. */
export type TemplateData = Partial<Pick<Issue, 'title' | 'description' | 'status' | 'priority' | 'estimate' | 'labels'>>

export type RepeatUnit = 'day' | 'week' | 'month'

/** A saved starting point for an issue. With a schedule it makes a new issue each time it comes due. */
export interface Template {
  id: number
  name: string
  /** Null for a template that can be used in any project. */
  projectId: number | null
  data: TemplateData
  every: number | null
  unit: RepeatUnit | null
  next: string | null
}

export interface SavedView {
  id: number
  name: string
  /** What the view shows; see `ViewData` in the store. */
  data: unknown
  position: number
}

export type Health = 'on_track' | 'at_risk' | 'off_track'

export interface ProjectUpdate {
  id: number
  projectId: number
  health: Health
  body: string
  created: number
}

/** What the tracker did on its own while loading. */
export interface Upkeep {
  created: number
  rolled: number
  closed: number
  archived: number
}

export interface Snapshot {
  projects: Project[]
  labels: Label[]
  cycles: Cycle[]
  issues: Issue[]
  statuses: StatusDef[]
  milestones: Milestone[]
  relations: Relation[]
  templates: Template[]
  views: SavedView[]
  /** `issue:12`, `project:3`, `cycle:4` or `view:2`, in the order they were pinned. */
  favourites: string[]
  updates: ProjectUpdate[]
  upkeep: Upkeep | null
}

export interface Comment {
  id: number
  issueId: number
  body: string
  created: number
}

export interface Activity {
  id: number
  field: string
  old: string | null
  new: string | null
  created: number
}

export interface Detail {
  comments: Comment[]
  activity: Activity[]
}

export type IssuePatch = Partial<Pick<Issue, 'title' | 'description' | 'status' | 'priority' | 'estimate' | 'due' | 'cycleId' | 'parentId' | 'milestoneId' | 'projectId' | 'labels' | 'sort'>> & {
  archived?: boolean
}

export type ProjectPatch = Partial<Pick<Project, 'name' | 'color' | 'description' | 'state' | 'starts' | 'target' | 'autoCloseDays' | 'autoArchiveDays'>>

export type NewIssue = Pick<Issue, 'projectId' | 'title'> & Partial<Pick<Issue, 'description' | 'status' | 'priority' | 'estimate' | 'due' | 'cycleId' | 'parentId' | 'milestoneId' | 'labels'>>

export type TemplateInput = Omit<Template, 'id'> & { id?: number }

export const api = {
  /** With `today`, the tracker first does its upkeep as of that date. */
  snapshot: (today: string) => call<Snapshot>('issues.snapshot', { today }),
  createProject: (name: string, key: string, color: string) => call<Project>('issues.createProject', { name, key, color }),
  updateProject: (id: number, patch: ProjectPatch) => call<Project>('issues.updateProject', { id, patch }),
  deleteProject: (id: number) => call('issues.deleteProject', { id }),
  createLabel: (name: string, color: string) => call<Label>('issues.createLabel', { name, color }),
  updateLabel: (label: Label) => call<Label>('issues.updateLabel', label),
  deleteLabel: (id: number) => call('issues.deleteLabel', { id }),
  createCycle: (projectId: number, name: string, starts: string, ends: string) => call<Cycle>('issues.createCycle', { projectId, name, starts, ends }),
  updateCycle: (cycle: Pick<Cycle, 'id' | 'name' | 'starts' | 'ends'>) => call<Cycle>('issues.updateCycle', cycle),
  deleteCycle: (id: number) => call('issues.deleteCycle', { id }),
  create: (issue: NewIssue) => call<Issue>('issues.create', issue),
  update: (id: number, patch: IssuePatch) => call<Issue>('issues.update', { id, patch }),
  updateMany: (ids: number[], patch: IssuePatch) => call<Issue[]>('issues.updateMany', { ids, patch }),
  remove: (id: number) => call('issues.delete', { id }),
  detail: (id: number) => call<Detail>('issues.detail', { id }),
  addComment: (issueId: number, body: string) => call<Comment>('issues.addComment', { issueId, body }),
  deleteComment: (id: number) => call('issues.deleteComment', { id }),

  createStatus: (projectId: number, name: string, kind: Kind, color: string) => call<StatusDef>('issues.createStatus', { projectId, name, kind, color }),
  updateStatus: (id: number, name: string, color: string) => call<StatusDef>('issues.updateStatus', { id, name, color }),
  /** Swaps a status with its neighbour of the same kind: -1 earlier, 1 later. */
  moveStatus: (id: number, by: -1 | 1) => call('issues.moveStatus', { id, by }),
  deleteStatus: (id: number) => call('issues.deleteStatus', { id }),
  saveMilestone: (milestone: { id?: number; projectId: number; name: string; target: string | null }) => call<Milestone>('issues.saveMilestone', milestone),
  deleteMilestone: (id: number) => call('issues.deleteMilestone', { id }),
  addRelation: (issueId: number, otherId: number, kind: RelationKind) => call<{ relation: Relation; issue: Issue | null }>('issues.addRelation', { issueId, otherId, kind }),
  removeRelation: (id: number) => call('issues.removeRelation', { id }),
  saveTemplate: (template: TemplateInput) => call<Template>('issues.saveTemplate', template),
  deleteTemplate: (id: number) => call('issues.deleteTemplate', { id }),
  saveView: (view: { id?: number; name: string; data: unknown }) => call<SavedView>('issues.saveView', view),
  deleteView: (id: number) => call('issues.deleteView', { id }),
  setFavourite: (target: string, on: boolean) => call('issues.setFavourite', { target, on }),
  addProjectUpdate: (projectId: number, health: Health, body: string) => call<ProjectUpdate>('issues.addProjectUpdate', { projectId, health, body }),
  deleteProjectUpdate: (id: number) => call('issues.deleteProjectUpdate', { id })
}
