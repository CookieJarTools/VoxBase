export type Role = 'inbox' | 'drafts' | 'sent' | 'archive' | 'junk' | 'trash' | 'all' | 'flagged' | ''
export type Category = 'Primary' | 'Other'
export type Security = 'Tls' | 'StartTls' | 'None'
export type Auth = 'Password' | 'Microsoft'
export type Filter = 'all' | 'unread' | 'flagged' | 'attachments'
/** A name, which may be empty, and an address. */
export type Person = [string, string]

export interface Server {
  host: string
  port: number
  security: Security
}

export interface Account {
  id: string
  name: string
  email: string
  username: string
  auth: Auth
  imap: Server
  smtp: Server
  signature: string
  notify: boolean
  serverSavesSent: boolean
}

export interface Settings {
  accounts: Account[]
  notifications: boolean
  notificationPreview: boolean
  doNotDisturb: boolean
  syncMinutes: number
  initialMessages: number
  undoSendSeconds: number
  markReadOnOpen: boolean
  splitInbox: boolean
  notifyOther: boolean
  monospaceBodies: boolean
  imageSenders: string[]
}

export interface Folder {
  id: number
  account: string
  path: string
  name: string
  role: Role
  unread: number
  unreadPrimary: number
  total: number
  depth: number
  /** Messages the server has that aren't on this computer. */
  onServerOnly: number
  /** How many of those are on their way. */
  downloading: number
}

export interface Summary {
  id: number
  account: string
  folder: number
  subject: string
  fromName: string
  fromAddr: string
  to: Person[]
  /** Seconds since 1970. */
  date: number
  snippet: string
  seen: boolean
  flagged: boolean
  answered: boolean
  attachments: boolean
  category: Category
}

export interface Detail extends Summary {
  cc: Person[]
  replyTo: Person[]
  hasBody: boolean
}

export interface Status {
  account: string
  state: 'connecting' | 'syncing' | 'idle' | 'error'
  error: string | null
  at: number
}

export interface Outgoing {
  id: number
  account: string
  sender: string
  recipients: string[]
  subject: string
  sendAfter: number
  state: 'queued' | 'sending' | 'failed'
  error: string | null
}

export interface DraftAttachment {
  name: string
  path: string
  size: number
}

export interface Draft {
  account: string
  to: string
  cc: string
  bcc: string
  subject: string
  body: string
  attachments: DraftAttachment[]
  inReplyTo: string
  references: string
  replyingTo: number | null
}

export interface SavedDraft {
  id: number
  draft: Draft
  updated: number
}

export interface Span {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
  strike?: boolean
  link?: string
}

/** One line of a message's text. No spans means the gap between two paragraphs. */
export interface Line {
  heading?: boolean
  quote?: boolean
  spans: Span[]
}

export interface Attachment {
  index: number
  name: string
  mime: string
  size: number
}

export interface PageLink {
  text: string
  url: string
}

/** What the reading pane shows for one message. */
export interface Opened {
  detail: Detail
  /** False while only the headers have been downloaded. */
  loaded: boolean
  /** The sender's mail opens with its images. */
  trusted: boolean
  simplified?: Line[]
  /** The sender's own plain-text version, when there is one beside the HTML. */
  plain?: Line[]
  original?: { page: string; remoteImages: number; links: PageLink[] }
  attachments?: Attachment[]
  unsubscribe?: string | null
}

export interface Snapshot {
  settings: Settings
  folders: Folder[]
  statuses: Status[]
  outbox: Outgoing[]
  drafts: SavedDraft[]
  unread: number
  microsoft: boolean
  /** Set when the accounts are Postie's own, shared with it: where its two files are. */
  shared: { settings: string; credentials: string } | null
  dataDir: string
}

export interface Preset {
  name: string
  domains: string[]
  hint: string
  microsoft: boolean
}

export interface Guess {
  imap: Server
  smtp: Server
  serverSavesSent: boolean
  auth: Auth
  preset: string | null
  hint: string | null
}

export interface SecretStore {
  kind: 'keyring' | 'file' | 'postie'
  detail: string
}

export type Preview = { name: string } & (
  | { kind: 'image'; url: string }
  /** The first pages of a PDF, as pictures. */
  | { kind: 'pages'; urls: string[]; total: number }
  | { kind: 'table'; rows: string[][]; more: boolean }
  | { kind: 'text'; text: string; more: boolean }
  | { kind: 'none' }
)

/** Where the list is looking. */
export type Nav = { kind: 'unified' } | { kind: 'flagged' } | { kind: 'folder'; id: number } | { kind: 'drafts' } | { kind: 'outbox' }
