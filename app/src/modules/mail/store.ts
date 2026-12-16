import { create } from 'zustand'
import { call, listen, messageOf, openUrl } from '../../lib/backend'
import { fail, toast, useShell } from '../../shell/store'
import type { Account, Category, Conversation, Draft, Filter, Folder, Nav, Opened, Outgoing, Preview, SavedDraft, Settings, Snapshot, Status, Summary, Thread } from './types'

const PAGE = 400
/** Kept on this computer rather than in the settings file shared with Postie, which wouldn't keep it. */
const CONVERSATIONS_KEY = 'voxbase.mail.conversations'

function storedConversations(): boolean {
  try {
    return globalThis.localStorage?.getItem(CONVERSATIONS_KEY) !== 'off'
  } catch {
    return true
  }
}

/** How the open message is shown: as plain styled text, the sender's own text part, or its HTML in a frame. */
export type Mode = 'simplified' | 'plain' | 'original'

export interface Composer {
  /** Tells one composer from the next, for work that finishes after it was replaced. */
  key: number
  draft: Draft
  draftId: number | null
  title: string
  error: string | null
  busy: boolean
  /** The draft as last saved, to tell when there is something new to keep. */
  saved: string
}

/** The remote images of the open message: hidden until asked for, then fetched by the back end. */
export interface Images {
  state: 'blocked' | 'loading' | 'shown'
  done: number
  failed: number
  /** `data:` addresses by the image's number in the page. */
  urls: Record<number, string>
}

const NO_IMAGES: Images = { state: 'blocked', done: 0, failed: 0, urls: {} }

interface MailState {
  loaded: boolean
  settings: Settings
  folders: Folder[]
  statuses: Status[]
  outbox: Outgoing[]
  drafts: SavedDraft[]
  unread: number
  microsoft: boolean
  shared: Snapshot['shared']
  dataDir: string

  nav: Nav
  screen: 'mail' | 'settings'
  filter: Filter
  /** Primary or Other, in an inbox that's split. */
  category: Category
  search: string
  /** A search looks in every folder rather than only the one shown. */
  everywhere: boolean
  limit: number
  /** The rows of the list: conversations, or single messages when grouping is off. */
  messages: Conversation[]
  /** The row open in the reading pane, by its `id`. */
  selected: number | null
  /** Every message of the open conversation, oldest first. */
  thread: Thread | null
  /** The messages of the open conversation shown in full; the rest are one line each. */
  expanded: number[]
  /** What has been read of each message shown in full, by id. `opened` is the one in focus. */
  bodies: Record<number, Opened>
  /** One row per conversation, your sent mail joined in. */
  conversations: boolean
  /** Messages ticked in the list for something done to several at once. */
  picked: number[]
  /** Messages read while the Unread filter is on, kept in the list until the view changes so they don't vanish mid-task. */
  kept: number[]
  opened: Opened | null
  mode: Mode
  images: Images
  composer: Composer | null
  /** The add or edit account dialog; `account` is null for a new one. */
  accountDialog: { account: Account | null } | null
  collapsed: string[]
  preview: Preview | null

  refresh(): Promise<void>
  reloadList(): Promise<void>
  navigate(nav: Nav): void
  showScreen(screen: 'mail' | 'settings'): void
  setFilter(filter: Filter): void
  setCategoryTab(category: Category): void
  setSearch(search: string): void
  setEverywhere(everywhere: boolean): void
  loadMore(): void
  /** Opens a row, or the conversation a message is in, in the reading pane. */
  select(id: number): Promise<void>
  /** Shows one message of the open conversation in full and puts it in focus. */
  focus(id: number): Promise<void>
  /** Folds a message of the open conversation back to one line. */
  collapse(id: number): void
  /** Shows every message of the open conversation in full. */
  expandAll(): void
  /** Moves the focus to the next or previous message of the open conversation (N and P). */
  stepMessage(by: number): void
  setConversations(on: boolean): void
  step(by: number): void
  /** Ticks or unticks one message, or with `range` everything from the last one ticked (or the open one) to it. */
  pick(id: number, range?: boolean): void
  pickAll(): void
  clearPicked(): void
  setMode(mode: Mode): void
  showImages(always: boolean): Promise<void>
  hideImages(): void

  seen(ids: number[], seen: boolean): void
  /** Marks the ticked messages, or the open one when none are ticked. With no `seen`, unread ones are marked read, otherwise unread. */
  seenTargets(seen?: boolean): void
  flag(id: number, flagged: boolean): void
  archive(id: number): void
  remove(id: number): void
  junk(id: number): void
  moveTo(id: number, folder: number): void
  setSenderCategory(id: number, category: Category): void
  /** Marks read everything the list shows, past the page loaded, on the server too. */
  markAllRead(): Promise<void>
  sync(): void
  downloadOlder(all: boolean): void

  compose(start?: { to?: string; subject?: string; body?: string }): Promise<void>
  /** A new message from a `mailto:` link. */
  composeLink(url: string): Promise<void>
  reply(id: number, all: boolean): Promise<void>
  forward(id: number): Promise<void>
  openDraft(saved: SavedDraft): void
  editDraft(patch: Partial<Draft>): void
  autosave(): Promise<void>
  closeComposer(): Promise<void>
  discardComposer(): Promise<void>
  send(): Promise<void>
  undoSend(id: number): Promise<void>
  retrySend(id: number): void
  deleteDraft(id: number): void

  saveSettings(patch: Partial<Settings>): void
  setAccountDialog(dialog: { account: Account | null } | null): void
  toggleAccount(id: string): void
  setPreview(preview: Preview | null): void
}

const DEFAULTS: Settings = {
  accounts: [],
  notifications: true,
  notificationPreview: true,
  doNotDisturb: false,
  syncMinutes: 5,
  initialMessages: 400,
  undoSendSeconds: 8,
  markReadOnOpen: true,
  splitInbox: true,
  notifyOther: false,
  monospaceBodies: false,
  imageSenders: []
}

export const senderOf = (message: { fromName: string; fromAddr: string }) => message.fromName || message.fromAddr || '(no sender)'
export const accountLabel = (account: Account) => account.email || account.name

/** Whether the list shows an inbox with its Primary and Other tabs. */
export function inboxSplit(state: Pick<MailState, 'settings' | 'nav' | 'folders'>): boolean {
  if (!state.settings.splitInbox) return false
  const nav = state.nav
  if (nav.kind === 'unified') return true
  return nav.kind === 'folder' && state.folders.find((folder) => folder.id === nav.id)?.role === 'inbox'
}

/** Unread mail in what the list shows, from the folders' counts: the inbox tab in view when it is split. Null where there's no such count. */
export function viewUnread(state: Pick<MailState, 'settings' | 'nav' | 'folders' | 'category'>): number | null {
  const nav = state.nav
  const split = inboxSplit(state)
  const of = (folder: Folder) => (!split ? folder.unread : state.category === 'Primary' ? folder.unreadPrimary : folder.unread - folder.unreadPrimary)
  if (nav.kind === 'unified') return state.folders.filter((folder) => folder.role === 'inbox').reduce((sum, folder) => sum + of(folder), 0)
  if (nav.kind !== 'folder') return null
  const folder = state.folders.find((entry) => entry.id === nav.id)
  return folder ? of(folder) : null
}

const synced = (folder: Folder) => folder.role !== 'all' && folder.role !== 'flagged'

/** The folders the list is showing, or a search is looking through: where older mail is downloaded for. */
export function downloadScope(state: Pick<MailState, 'nav' | 'folders' | 'search' | 'everywhere'>): Folder[] {
  const nav = state.nav
  const everywhere = state.everywhere && state.search.trim() !== ''
  return state.folders.filter(synced).filter((folder) => {
    if (nav.kind === 'drafts' || nav.kind === 'outbox') return false
    if (everywhere) return folder.role !== 'trash' && folder.role !== 'junk'
    if (nav.kind === 'folder') return folder.id === nav.id
    return nav.kind === 'unified' && folder.role === 'inbox'
  })
}

export function navTitle(state: Pick<MailState, 'nav' | 'folders'>): string {
  const nav = state.nav
  switch (nav.kind) {
    case 'unified':
      return 'All inboxes'
    case 'flagged':
      return 'Flagged'
    case 'drafts':
      return 'Drafts'
    case 'outbox':
      return 'Outbox'
    case 'folder':
      return state.folders.find((folder) => folder.id === nav.id)?.name ?? ''
  }
}

/** Opens a web link in the system browser. An address to write to opens a new message here instead. */
export function openLink(url: string) {
  if (/^mailto:/i.test(url)) {
    void useMail.getState().composeLink(url)
    return
  }
  if (!/^https?:\/\//i.test(url)) return
  void openUrl(url).catch(fail)
}

let composerKey = 0
/** The draft save in flight, so closing or sending waits for it instead of saving a second copy. */
let saving: Promise<void> = Promise.resolve()
let searchTimer: ReturnType<typeof setTimeout> | undefined
let refreshTimer: ReturnType<typeof setTimeout> | undefined

export const useMail = create<MailState>((set, get) => {
  /** A row's own messages for a row's id, so an action on a conversation reaches all of it here; other ids as they are. */
  const expand = (ids: number[]): number[] => {
    const rows = get().messages
    const all = ids.flatMap((id) => rows.find((row) => row.id === id)?.ids ?? [id])
    return [...new Set(all)]
  }

  /** Whether a row holds any of these messages. */
  const holds = (row: Conversation, ids: number[]) => ids.includes(row.id) || row.ids.some((id) => ids.includes(id))

  /** Applies a change to messages wherever they are shown: their rows, the open conversation and the open message. */
  const patch = (ids: number[], change: Partial<Summary>) =>
    set((state) => ({
      messages: state.messages.map((row) => (holds(row, ids) ? { ...row, ...change } : row)),
      thread: state.thread && { ...state.thread, messages: state.thread.messages.map((message) => (ids.includes(message.id) ? { ...message, ...change } : message)) },
      opened: state.opened && ids.includes(state.opened.detail.id) ? { ...state.opened, detail: { ...state.opened.detail, ...change } } : state.opened,
      bodies: Object.fromEntries(Object.entries(state.bodies).map(([id, body]) => [id, ids.includes(Number(id)) ? { ...body, detail: { ...body.detail, ...change } } : body]))
    }))

  /** Reads messages of the open conversation for showing in full, a few at a time. */
  const loadBodies = async (ids: number[]) => {
    const key = get().selected
    const queue = ids.filter((id) => !get().bodies[id]?.loaded)
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        try {
          const body = await call<Opened>('mail.open', { id })
          if (get().selected !== key) return
          set((state) => ({ bodies: { ...state.bodies, [id]: body } }))
        } catch (error) {
          fail(error)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
  }

  /** Moves the unread counts at once for messages that just turned read or unread; the back end's own numbers follow. */
  const recount = (flipped: Summary[], seen: boolean) => {
    if (flipped.length === 0) return
    const by = seen ? -1 : 1
    set((state) => {
      const folders = state.folders.map((folder) => {
        const here = flipped.filter((message) => message.folder === folder.id)
        if (here.length === 0) return folder
        const primary = here.filter((message) => message.category === 'Primary').length
        return { ...folder, unread: Math.max(0, folder.unread + by * here.length), unreadPrimary: Math.max(0, folder.unreadPrimary + by * primary) }
      })
      const inboxes = new Set(state.folders.filter((folder) => folder.role === 'inbox').map((folder) => folder.id))
      const counted = flipped.filter((message) => inboxes.has(message.folder) && (!state.settings.splitInbox || message.category === 'Primary')).length
      return { folders, unread: Math.max(0, state.unread + by * counted) }
    })
  }

  /** The rows holding any of `ids` that aren't yet `seen` that way: what the unread counts move by. */
  const flipping = (ids: number[], seen: boolean): Summary[] => get().messages.filter((row) => holds(row, ids) && row.seen !== seen)

  /** What a change to read state applies to: the ticked messages, or else the open one. */
  const targets = (): number[] => {
    const { picked, selected } = get()
    if (picked.length > 0) return picked
    return selected === null ? [] : [selected]
  }

  /** Takes a message out of the list at once, moving the selection to the one that took its place. */
  const leave = (id: number) => {
    const { messages, selected } = get()
    const at = messages.findIndex((message) => message.id === id)
    const next = at < 0 ? undefined : (messages[at + 1] ?? messages[at - 1])
    set((state) => ({ messages: messages.filter((message) => message.id !== id), picked: state.picked.filter((entry) => entry !== id) }))
    if (selected !== id) return
    if (next) void get().select(next.id)
    else set({ selected: null, opened: null, thread: null, expanded: [], bodies: {} })
  }

  const act = (command: string, args: object, done?: string) =>
    call(`mail.${command}`, args)
      .then(() => done && toast('ok', done))
      .catch((error) => {
        fail(error)
        void get().refresh()
      })

  const startComposer = (draft: Draft, draftId: number | null, title: string) => {
    void get()
      .closeComposer()
      .then(() => set({ composer: { key: ++composerKey, draft, draftId, title, error: null, busy: false, saved: JSON.stringify(draft) } }))
  }

  /** A fresh view: nothing ticked, nothing kept from the last one. */
  const fresh = { picked: [] as number[], kept: [] as number[] }

  const listArgs = () => {
    const state = get()
    const nav = state.nav
    const view = nav.kind === 'folder' ? { kind: 'folder', id: nav.id } : nav.kind === 'flagged' ? { kind: 'flagged' } : { kind: 'unified', role: 'inbox' }
    return {
      view,
      category: inboxSplit(state) ? state.category : null,
      filter: state.filter,
      search: state.search,
      everywhere: state.everywhere,
      limit: state.limit,
      conversations: state.conversations
    }
  }

  return {
    loaded: false,
    settings: DEFAULTS,
    folders: [],
    statuses: [],
    outbox: [],
    drafts: [],
    unread: 0,
    microsoft: false,
    shared: null,
    dataDir: '',

    nav: { kind: 'unified' },
    screen: 'mail',
    filter: 'all',
    category: 'Primary',
    search: '',
    everywhere: true,
    limit: PAGE,
    messages: [],
    selected: null,
    thread: null,
    expanded: [],
    bodies: {},
    conversations: storedConversations(),
    picked: [],
    kept: [],
    opened: null,
    mode: 'simplified',
    images: NO_IMAGES,
    composer: null,
    accountDialog: null,
    collapsed: [],
    preview: null,

    refresh: async () => {
      try {
        const snapshot = await call<Snapshot>('mail.snapshot', { conversations: get().conversations })
        const first = !get().loaded
        set({ ...snapshot, loaded: true })
        const nav = get().nav
        if (nav.kind === 'folder' && !snapshot.folders.some((folder) => folder.id === nav.id)) set({ nav: { kind: 'unified' } })
        if (first && snapshot.settings.accounts.length === 0) set({ screen: 'settings' })
        await get().reloadList()
        const { opened, selected } = get()
        if (selected === null) return
        // The open conversation picks up what joined it, such as a reply you just sent.
        const thread = await call<Thread>('mail.thread', { id: opened?.detail.id ?? selected })
        if (get().selected === selected) set({ thread })
        // A message opened before its body arrived is read again once it has.
        if (opened && !opened.loaded) {
          const again = await call<Opened>('mail.open', { id: opened.detail.id })
          if (again.loaded && get().opened?.detail.id === opened.detail.id) set((state) => ({ opened: again, bodies: { ...state.bodies, [again.detail.id]: again } }))
        }
        const waiting = get().expanded.filter((id) => get().bodies[id] && !get().bodies[id].loaded && id !== get().opened?.detail.id)
        if (waiting.length > 0) void loadBodies(waiting)
      } catch (error) {
        if (!get().loaded) fail(error)
      }
    },

    reloadList: async () => {
      const nav = get().nav
      if (nav.kind === 'drafts' || nav.kind === 'outbox') return set({ messages: [] })
      const args = listArgs()
      const messages = await call<Conversation[]>('mail.list', args)
      // Only the answer to the newest question is shown.
      if (JSON.stringify(args) !== JSON.stringify(listArgs())) return
      set((state) => {
        // Under the Unread filter, what was just read stays where it was until the view changes.
        const listed = new Set(messages.map((message) => message.id))
        const stay = state.filter === 'unread' ? state.messages.filter((message) => state.kept.includes(message.id) && !listed.has(message.id)) : []
        const shown = stay.length > 0 ? [...messages, ...stay].sort((a, b) => b.date - a.date) : messages
        const present = new Set(shown.map((message) => message.id))
        return { messages: shown, picked: state.picked.filter((id) => present.has(id)) }
      })
    },

    navigate: (nav) => {
      const same = JSON.stringify(nav) === JSON.stringify(get().nav)
      set({ screen: 'mail', nav })
      if (!same) set({ ...fresh, category: 'Primary', limit: PAGE, search: '', selected: null, opened: null, thread: null, expanded: [], bodies: {}, messages: [] })
      get().reloadList().catch(fail)
    },
    showScreen: (screen) => set({ screen }),
    setFilter: (filter) => {
      set({ ...fresh, filter })
      get().reloadList().catch(fail)
    },
    setCategoryTab: (category) => {
      set({ ...fresh, category, selected: null, opened: null, thread: null, expanded: [], bodies: {}, limit: PAGE })
      get().reloadList().catch(fail)
    },
    setSearch: (search) => {
      set({ ...fresh, search })
      clearTimeout(searchTimer)
      searchTimer = setTimeout(() => get().reloadList().catch(fail), 180)
    },
    setEverywhere: (everywhere) => {
      set({ ...fresh, everywhere })
      get().reloadList().catch(fail)
    },
    loadMore: () => {
      set((state) => ({ limit: state.limit + PAGE }))
      get().reloadList().catch(fail)
    },

    select: async (id) => {
      const rows = get().messages
      const row = rows.find((entry) => entry.id === id) ?? rows.find((entry) => entry.ids.includes(id))
      const key = row?.id ?? id
      if (get().selected === key && get().opened) return
      set({ selected: key, opened: null, thread: null, expanded: [], bodies: {}, images: NO_IMAGES, preview: null })
      try {
        const thread = await call<Thread>('mail.thread', { id })
        if (get().selected !== key) return
        const here = row?.ids ?? [id]
        // A message asked for by name; else the first unread one here; else the newest, which may be your reply.
        const unread = thread.messages.filter((message) => here.includes(message.id) && !message.seen).map((message) => message.id)
        const focus = id !== key ? id : (unread[0] ?? thread.messages.at(-1)?.id ?? id)
        // Unread messages and the newest open in full; the rest fold to a line each.
        const open = [...new Set([...unread, ...(thread.messages.length > 0 ? [thread.messages.at(-1)!.id] : []), focus])]
        set({ thread, expanded: open })
        await get().focus(focus)
        void loadBodies(open.filter((entry) => entry !== focus))
        if (get().selected === key && get().settings.markReadOnOpen) get().seen(here, true)
      } catch (error) {
        if (get().selected === key) set({ selected: null })
        fail(error)
      }
    },

    focus: async (id) => {
      const key = get().selected
      try {
        const opened = await call<Opened>('mail.open', { id })
        if (get().selected !== key) return
        const original = opened.trusted && opened.original !== undefined
        // The first message sets how the conversation is shown; moving between its messages keeps it.
        const first = get().opened === null
        // Only the conversation pane changes here: the row and the unread counts move in `seen`, so they move once.
        set((state) => ({
          opened,
          images: NO_IMAGES,
          mode: first ? (original ? 'original' : 'simplified') : state.mode,
          expanded: state.expanded.includes(id) ? state.expanded : [...state.expanded, id],
          bodies: { ...state.bodies, [id]: opened },
          thread: state.thread && { ...state.thread, messages: state.thread.messages.map((message) => (message.id === id ? { ...message, seen: opened.detail.seen } : message)) }
        }))
        if (original && opened.original!.remoteImages > 0) void get().showImages(false)
      } catch (error) {
        fail(error)
      }
    },

    collapse: (id) => set((state) => ({ expanded: state.expanded.filter((entry) => entry !== id) })),

    expandAll: () => {
      const members = get().thread?.messages.map((message) => message.id) ?? []
      set({ expanded: members })
      void loadBodies(members)
    },

    stepMessage: (by) => {
      const { thread, opened } = get()
      if (!thread || thread.messages.length === 0) return
      const at = thread.messages.findIndex((message) => message.id === opened?.detail.id)
      const next = thread.messages[at < 0 ? 0 : Math.max(0, Math.min(thread.messages.length - 1, at + by))]
      if (next && next.id !== opened?.detail.id) void get().focus(next.id)
    },

    setConversations: (on) => {
      try {
        globalThis.localStorage?.setItem(CONVERSATIONS_KEY, on ? 'on' : 'off')
      } catch {
        // Kept for this session only.
      }
      set({ ...fresh, conversations: on, selected: null, opened: null, thread: null, expanded: [], bodies: {}, messages: [] })
      void get().refresh()
    },

    step: (by) => {
      const { messages, selected } = get()
      if (messages.length === 0) return
      const at = messages.findIndex((message) => message.id === selected)
      const next = messages[at < 0 ? 0 : Math.max(0, Math.min(messages.length - 1, at + by))]
      if (next.id !== selected) void get().select(next.id)
    },

    pick: (id, range = false) => {
      const { messages, picked, selected } = get()
      const anchor = picked.at(-1) ?? selected
      if (range && anchor !== null && anchor !== undefined) {
        const from = messages.findIndex((message) => message.id === anchor)
        const to = messages.findIndex((message) => message.id === id)
        if (from >= 0 && to >= 0) {
          const span = messages.slice(Math.min(from, to), Math.max(from, to) + 1).map((message) => message.id)
          // The anchor stays last, so the next range starts from it again.
          return set({ picked: [...picked.filter((entry) => !span.includes(entry)), ...span.filter((entry) => entry !== anchor), anchor] })
        }
      }
      set({ picked: picked.includes(id) ? picked.filter((entry) => entry !== id) : [...picked, id] })
    },
    pickAll: () => set((state) => ({ picked: state.messages.map((message) => message.id) })),
    clearPicked: () => set({ picked: [] }),

    setMode: (mode) => set({ mode }),

    showImages: async (always) => {
      const opened = get().opened
      if (!opened?.original) return
      const id = opened.detail.id
      const count = opened.original.remoteImages
      set({ mode: 'original' })
      if (always) {
        call('mail.trustSender', { sender: opened.detail.fromAddr, trusted: true })
          .then(() => toast('ok', `Mail from ${senderOf(opened.detail)} will show images from now on`))
          .catch(fail)
        set({ opened: { ...opened, trusted: true } })
      }
      if (get().images.state !== 'blocked' || count === 0) return
      set({ images: { state: 'loading', done: 0, failed: 0, urls: {} } })
      const urls: Record<number, string> = {}
      let next = 0
      let failed = 0
      // A few at a time, so one slow server doesn't hold up the rest.
      const worker = async () => {
        while (next < count && get().opened?.detail.id === id) {
          const index = next++
          try {
            urls[index] = (await call<{ url: string }>('mail.image', { id, index })).url
          } catch {
            failed++
          }
          if (get().opened?.detail.id === id) set((state) => ({ images: { ...state.images, done: state.images.done + 1, failed } }))
        }
      }
      await Promise.all(Array.from({ length: Math.min(6, count) }, worker))
      if (get().opened?.detail.id === id) set({ images: { state: 'shown', done: count, failed, urls } })
    },

    hideImages: () => {
      const opened = get().opened
      if (!opened) return
      set({ mode: 'simplified', images: NO_IMAGES })
      if (opened.trusted) {
        call('mail.trustSender', { sender: opened.detail.fromAddr, trusted: false })
          .then(() => toast('info', `Images from ${senderOf(opened.detail)} are hidden again`))
          .catch(fail)
        set({ opened: { ...opened, trusted: false } })
      }
    },

    seen: (ids, seen) => {
      const all = expand(ids)
      if (all.length === 0) return
      const flipped = flipping(all, seen)
      patch(all, { seen })
      recount(flipped, seen)
      if (seen && get().filter === 'unread') set((state) => ({ kept: [...state.kept, ...flipped.map((row) => row.id)] }))
      void act('markSeen', { ids: all, seen })
    },
    seenTargets: (seen) => {
      const ids = targets()
      if (ids.length === 0) return
      const state = get()
      const known = [...state.messages, ...(state.opened ? [state.opened.detail] : [])].filter((message) => ids.includes(message.id))
      const to = seen ?? known.some((message) => !message.seen)
      state.seen(ids, to)
      if (ids.length > 1) {
        set({ picked: [] })
        toast('ok', `Marked ${ids.length} as ${to ? 'read' : 'unread'}`, { label: 'Undo', run: () => get().seen(ids, !to) })
      }
    },
    flag: (id, flagged) => {
      // Flagging a conversation flags its newest message; taking the flag off takes it off them all.
      const ids = flagged ? [id] : expand([id])
      patch(ids, { flagged })
      if (!flagged) set((state) => ({ messages: state.messages.map((row) => (row.id === id ? { ...row, flagged } : row)) }))
      void act('flag', { ids, flagged })
    },
    archive: (id) => {
      const ids = expand([id])
      leave(id)
      void act('archive', { ids }, 'Archived')
    },
    remove: (id) => {
      const ids = expand([id])
      leave(id)
      void act('delete', { ids }, 'Deleted')
    },
    junk: (id) => {
      const message = get().messages.find((entry) => entry.id === id) ?? get().opened?.detail
      if (message && !get().folders.some((folder) => folder.account === message.account && folder.role === 'junk')) {
        return toast('info', 'This account has no Junk folder.')
      }
      const ids = expand([id])
      leave(id)
      void act('junk', { ids }, 'Moved to Junk')
    },
    moveTo: (id, folder) => {
      const name = get().folders.find((entry) => entry.id === folder)?.name ?? 'the folder'
      const ids = expand([id])
      leave(id)
      void act('move', { ids, folder }, `Moved to ${name}`)
    },
    setSenderCategory: (id, category) => {
      if (inboxSplit(get()) && get().category !== category) leave(id)
      call<{ sender: string } | null>('mail.setCategory', { id, category })
        .then((reply) => reply && toast('ok', `Mail from ${reply.sender} now goes to ${category}`))
        .catch(fail)
    },
    markAllRead: async () => {
      const nav = get().nav
      if (nav.kind === 'drafts' || nav.kind === 'outbox') return
      const shown = get().messages.filter((message) => !message.seen)
      patch(
        shown.map((message) => message.id),
        { seen: true }
      )
      recount(shown, true)
      set({ picked: [] })
      try {
        const { ids } = await call<{ ids: number[] }>('mail.markAllSeen', listArgs())
        if (ids.length === 0) return toast('info', 'Nothing here is unread')
        toast('ok', `Marked ${ids.length} as read`, { label: 'Undo', run: () => get().seen(ids, false) })
      } catch (error) {
        fail(error)
        void get().refresh()
      }
    },
    sync: () => {
      if (get().settings.accounts.length === 0) return toast('info', 'Add an account first.')
      void act('sync', {}, 'Checking for new mail')
    },
    downloadOlder: (all) => {
      const folders = downloadScope(get())
        .filter((folder) => folder.onServerOnly > 0)
        .map((folder) => folder.id)
      void act('downloadOlder', { folders, all }, all ? 'Downloading all older emails' : 'Downloading older emails')
    },

    compose: async (start = {}) => {
      const state = get()
      if (state.settings.accounts.length === 0) {
        toast('info', 'Add an account first.')
        return set({ screen: 'settings', accountDialog: { account: null } })
      }
      const nav = state.nav
      const account = nav.kind === 'folder' ? state.folders.find((folder) => folder.id === nav.id)?.account : undefined
      try {
        startComposer(await call<Draft>('mail.newDraft', { account, ...start }), null, 'New message')
      } catch (error) {
        fail(error)
      }
    },
    composeLink: async (url) => {
      try {
        startComposer(await call<Draft>('mail.compose', { url }), null, 'New message')
      } catch (error) {
        fail(error)
      }
    },
    reply: async (id, all) => {
      try {
        startComposer(await call<Draft>('mail.reply', { id, all }), null, all ? 'Reply all' : 'Reply')
      } catch (error) {
        fail(error)
      }
    },
    forward: async (id) => {
      try {
        startComposer(await call<Draft>('mail.forward', { id }), null, 'Forward')
      } catch (error) {
        fail(error)
      }
    },
    openDraft: (saved) => startComposer(saved.draft, saved.id, 'Draft'),
    editDraft: (change) => set((state) => (state.composer ? { composer: { ...state.composer, error: null, draft: { ...state.composer.draft, ...change } } } : {})),

    autosave: () => {
      saving = saving.then(async () => {
        const composer = get().composer
        if (!composer || composer.busy) return
        const now = JSON.stringify(composer.draft)
        if (now === composer.saved) return
        try {
          const draftId = await call<number | null>('mail.saveDraft', { draftId: composer.draftId, draft: composer.draft })
          set((state) => (state.composer?.key === composer.key ? { composer: { ...state.composer, draftId, saved: now } } : {}))
        } catch {
          // Tried again on the next change.
        }
      })
      return saving
    },
    closeComposer: async () => {
      await saving
      const composer = get().composer
      if (!composer) return
      set({ composer: null })
      // A new message closed as it was opened (at most a signature in it) isn't worth a draft.
      if (composer.draftId === null && JSON.stringify(composer.draft) === composer.saved) return
      try {
        const kept = await call<number | null>('mail.saveDraft', { draftId: composer.draftId, draft: composer.draft })
        if (kept !== null) toast('info', 'Saved to Drafts')
      } catch (error) {
        fail(error)
      }
    },
    discardComposer: async () => {
      await saving
      const composer = get().composer
      set({ composer: null })
      if (composer?.draftId != null) await call('mail.deleteDraft', { id: composer.draftId }).catch(fail)
    },
    send: async () => {
      await saving
      const composer = get().composer
      if (!composer || composer.busy) return
      set({ composer: { ...composer, busy: true, error: null } })
      try {
        const sent = await call<{ id: number; undoSeconds: number }>('mail.send', { draftId: composer.draftId, draft: composer.draft })
        set({ composer: null })
        if (sent.undoSeconds > 0) toast('info', `Sending in ${sent.undoSeconds} seconds`, { label: 'Undo', run: () => void get().undoSend(sent.id) })
        else toast('info', 'Sending')
      } catch (error) {
        set((state) => (state.composer?.key === composer.key ? { composer: { ...state.composer, busy: false, error: messageOf(error) } } : {}))
      }
    },
    undoSend: async (id) => {
      try {
        startComposer(await call<Draft>('mail.undoSend', { id }), null, 'New message')
      } catch (error) {
        fail(error)
      }
    },
    retrySend: (id) => void act('retrySend', { id }),
    deleteDraft: (id) => {
      if (get().composer?.draftId === id) set({ composer: null })
      void act('deleteDraft', { id })
    },

    saveSettings: (change) => {
      set((state) => ({ settings: { ...state.settings, ...change } }))
      void act('saveSettings', { settings: change })
    },
    setAccountDialog: (accountDialog) => set({ accountDialog }),
    toggleAccount: (id) => set((state) => ({ collapsed: state.collapsed.includes(id) ? state.collapsed.filter((entry) => entry !== id) : [...state.collapsed, id] })),
    setPreview: (preview) => set({ preview })
  }
})

let started = false

/** Loads the mail once and keeps it fresh from the back end's events. Safe to call from every component. */
export function startMail() {
  if (started) return
  started = true
  const store = useMail.getState
  const soon = () => {
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => void store().refresh(), 120)
  }
  listen('mail-changed', soon)
  listen<Status[]>('mail-status', (statuses) => useMail.setState({ statuses }))
  // New mail is announced on the desktop by the back end; clicking the notification lands here.
  listen<{ id: number | null }>('mail-open', ({ id }) => {
    useShell.getState().setModule('mail')
    if (id !== null) void openMessage(id)
  })
  listen<{ subject: string; error: string }>('mail-send-failed', ({ subject, error }) => {
    toast('error', `Couldn't send “${subject}”: ${error}`, { label: 'Open Outbox', run: () => store().navigate({ kind: 'outbox' }) })
  })
  // Coming back to the window picks up what changed meanwhile, such as accounts edited in Postie.
  window.addEventListener('focus', soon)
  void store().refresh()
}

/** Brings a message up from anywhere, such as a new-mail toast. */
async function openMessage(id: number) {
  useShell.getState().setModule('mail')
  const store = useMail.getState()
  if (!store.messages.some((row) => row.id === id || row.ids.includes(id))) {
    useMail.setState({ nav: { kind: 'unified' }, filter: 'all', search: '', screen: 'mail' })
    await store.reloadList().catch(fail)
  }
  useMail.setState({ screen: 'mail' })
  await useMail.getState().select(id)
}
