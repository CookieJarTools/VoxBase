import { call } from '../../lib/backend'

export interface NoteMeta {
  id: number
  title: string
  /** Folder path with `/` between levels; empty for the top level. */
  folder: string
  pinned: boolean
  /** The note opens only while the locked notes are unlocked. Until then its excerpt, tags and links are empty. */
  locked: boolean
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

export type NotePatch = Partial<Pick<Note, 'title' | 'body' | 'folder' | 'pinned' | 'locked'>>

export interface LockState {
  /** Whether the locked notes are open. */
  open: boolean
  /** How the system checks who is there: its own prompt, or the account's password typed into VoxBase. Null where it can't. */
  method: 'prompt' | 'password' | null
}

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
  lockState: () => call<LockState>('notes.lockState'),
  /** Opens the locked notes if the system confirms who is there. False for a wrong password or a cancelled prompt. */
  unlock: (password?: string) => call<boolean>('notes.unlock', { password }),
  lock: () => call('notes.lock'),
  /** Keeps a picture for a note; `data` is its bytes in base64. Returns the id its text shows it by, as `![](image:<id>)`. */
  addImage: (noteId: number, mime: string, data: string) => call<number>('notes.addImage', { noteId, mime, data }),
  image: (id: number) => call<{ mime: string; data: string }>('notes.image', { id }),
  /** Gives a note its own copy of each picture that belongs to another note. Returns `[old id, new id]` pairs. */
  copyImages: (noteId: number, ids: number[]) => call<[number, number][]>('notes.copyImages', { noteId, ids }),
  search: (query: string) => call<Hit[]>('notes.search', { query }),
  /** The notes whose text mentions `query` as a whole word, such as an issue key. */
  mentioning: (query: string) => call<NoteMeta[]>('notes.mentioning', { query })
}
