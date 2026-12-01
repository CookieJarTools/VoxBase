import { call } from '../../lib/backend'

export interface NoteMeta {
  id: number
  title: string
  /** Folder path with `/` between levels; empty for the top level. */
  folder: string
  pinned: boolean
  created: number
  updated: number
  tags: string[]
  /** The titles this note links to, whether or not a note by that name exists yet. */
  links: string[]
  excerpt: string
}

export interface Note extends NoteMeta {
  body: string
}

export interface Library {
  notes: NoteMeta[]
  folders: string[]
}

export interface Hit {
  id: number
  title: string
  /** The matching text, with the match between `\u0001` and `\u0002`. */
  snippet: string
}

export type NotePatch = Partial<Pick<Note, 'title' | 'body' | 'folder' | 'pinned'>>

export const api = {
  library: () => call<Library>('notes.library'),
  get: (id: number) => call<Note>('notes.get', { id }),
  byTitle: (title: string) => call<Note | null>('notes.byTitle', { title }),
  create: (title: string, folder: string, body = '') => call<Note>('notes.create', { title, folder, body }),
  update: (id: number, patch: NotePatch) => call<Note>('notes.update', { id, patch }),
  remove: (id: number) => call('notes.delete', { id }),
  createFolder: (path: string) => call<string>('notes.createFolder', { path }),
  renameFolder: (from: string, to: string) => call<string>('notes.renameFolder', { from, to }),
  deleteFolder: (path: string) => call('notes.deleteFolder', { path }),
  search: (query: string) => call<Hit[]>('notes.search', { query }),
  /** The notes whose text mentions `query` as a whole word, such as an issue key. */
  mentioning: (query: string) => call<NoteMeta[]>('notes.mentioning', { query })
}
