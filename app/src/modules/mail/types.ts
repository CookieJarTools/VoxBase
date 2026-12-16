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

/** One row of the list: a conversation, or a single message when grouping is off. */
export interface Conversation extends Summary {
  thread: number
  /** Its messages in the folder shown: what read, flag, archive and delete act on. */
  ids: number[]
  count: number
  /** Who wrote, in the order they first did: name, address, and whether it was you. */
  people: [string, string, boolean][]
  lastFromMe: boolean
  /** You wrote after the last message you received. */
  replied: boolean
  yourReply: { id: number; date: number; snippet: string } | null
  latestFrom: Person
}

/** One message of the conversation open in the reading pane. */
export interface ThreadMessage extends Summary {
  fromMe: boolean
  /** The folder it is in, such as `sent`. */
  role: Role
  /** The message of this conversation it answers. */
  replyingTo: number | null
}

/** A reply still in the outbox, shown at the end of its conversation. */
export interface Sending {
  id: number
  subject: string
  recipients: string[]
  sendAfter: number
  state: Outgoing['state']
  snippet: string
}

export interface Thread {
  messages: ThreadMessage[]
  sending: Sending[]
  /** The names of the files in each message that has any, by message id. */
  files: Record<string, string[]>
}

/** Where the parts of a message start, as indexes into its simplified lines: what repeats an earlier
 *  message folds away. */
export interface Fold {
  /** The quoted history, from here to the end. */
  history?: number
  /** The signature, from here to the history or the end. */
  signature?: number
  /** How many earlier messages the history quotes. */
  quoted: number
  /** Who wrote the first quoted message, and the day, in seconds. */
  quotedFrom?: { name: string; date?: number }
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
  fold?: Fold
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
