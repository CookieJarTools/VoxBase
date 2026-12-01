import { call } from '../../lib/backend'

export type Status = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done' | 'cancelled'

export interface Project {
  id: number
  key: string
  name: string
  color: string
  description: string
  created: number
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
  /** `YYYY-MM-DD`, as are `ends` and an issue's `due`. */
  starts: string
  ends: string
}

export interface Issue {
  id: number
  projectId: number
  number: number
  key: string
  title: string
  description: string
  status: Status
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority: number
  estimate: number | null
  due: string | null
  cycleId: number | null
  parentId: number | null
  labels: number[]
  sort: number
  created: number
  updated: number
  completed: number | null
}

export interface Snapshot {
  projects: Project[]
  labels: Label[]
  cycles: Cycle[]
  issues: Issue[]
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

export type IssuePatch = Partial<Pick<Issue, 'title' | 'description' | 'status' | 'priority' | 'estimate' | 'due' | 'cycleId' | 'parentId' | 'projectId' | 'labels' | 'sort'>>

export type NewIssue = Pick<Issue, 'projectId' | 'title'> & Partial<Pick<Issue, 'description' | 'status' | 'priority' | 'estimate' | 'due' | 'cycleId' | 'labels'>>

export const api = {
  snapshot: () => call<Snapshot>('issues.snapshot'),
  createProject: (name: string, key: string, color: string) => call<Project>('issues.createProject', { name, key, color }),
  updateProject: (project: Pick<Project, 'id' | 'name' | 'color' | 'description'>) => call<Project>('issues.updateProject', project),
  deleteProject: (id: number) => call('issues.deleteProject', { id }),
  createLabel: (name: string, color: string) => call<Label>('issues.createLabel', { name, color }),
  updateLabel: (label: Label) => call<Label>('issues.updateLabel', label),
  deleteLabel: (id: number) => call('issues.deleteLabel', { id }),
  createCycle: (projectId: number, name: string, starts: string, ends: string) => call<Cycle>('issues.createCycle', { projectId, name, starts, ends }),
  updateCycle: (cycle: Pick<Cycle, 'id' | 'name' | 'starts' | 'ends'>) => call<Cycle>('issues.updateCycle', cycle),
  deleteCycle: (id: number) => call('issues.deleteCycle', { id }),
  create: (issue: NewIssue) => call<Issue>('issues.create', issue),
  update: (id: number, patch: IssuePatch) => call<Issue>('issues.update', { id, patch }),
  remove: (id: number) => call('issues.delete', { id }),
  detail: (id: number) => call<Detail>('issues.detail', { id }),
  addComment: (issueId: number, body: string) => call<Comment>('issues.addComment', { issueId, body }),
  deleteComment: (id: number) => call('issues.deleteComment', { id })
}
