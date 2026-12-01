import { create } from 'zustand'
import { call, inTauri, listen, messageOf } from '../../lib/backend'
import { fail, toast, useShell } from '../../shell/store'
import type { Account, Category, Draft, Filter, Folder, Nav, Opened, Outgoing, Preview, SavedDraft, Settings, Snapshot, Status, Summary } from './types'

const PAGE = 400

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
  messages: Summary[]
  selected: number | null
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
  select(id: number): Promise<void>
  step(by: number): void
  setMode(mode: Mode): void
  showImages(always: boolean): Promise<void>
  hideImages(): void

  seen(ids: number[], seen: boolean): void
  flag(id: number, flagged: boolean): void
  archive(id: number): void
  remove(id: number): void
  junk(id: number): void
  moveTo(id: number, folder: number): void
  setSenderCategory(id: number, category: Category): void
  markAllRead(): void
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
  if (inTauri) void import('@tauri-apps/plugin-opener').then((opener) => opener.openUrl(url)).catch(fail)
  else window.open(url, '_blank', 'noreferrer')
}

let composerKey = 0
/** The draft save in flight, so closing or sending waits for it instead of saving a second copy. */
let saving: Promise<void> = Promise.resolve()
let searchTimer: ReturnType<typeof setTimeout> | undefined
let refreshTimer: ReturnType<typeof setTimeout> | undefined

export const useMail = create<MailState>((set, get) => {
  /** Applies a change to one message wherever it is shown. */
  const patch = (ids: number[], change: Partial<Summary>) =>
    set((state) => ({
      messages: state.messages.map((message) => (ids.includes(message.id) ? { ...message, ...change } : message)),
      opened: state.opened && ids.includes(state.opened.detail.id) ? { ...state.opened, detail: { ...state.opened.detail, ...change } } : state.opened
    }))

  /** Takes a message out of the list at once, moving the selection to the one that took its place. */
  const leave = (id: number) => {
    const { messages, selected } = get()
    const at = messages.findIndex((message) => message.id === id)
    const next = at < 0 ? undefined : (messages[at + 1] ?? messages[at - 1])
    set({ messages: messages.filter((message) => message.id !== id) })
    if (selected !== id) return
    if (next) void get().select(next.id)
    else set({ selected: null, opened: null })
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
      limit: state.limit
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
    opened: null,
    mode: 'simplified',
    images: NO_IMAGES,
    composer: null,
    accountDialog: null,
    collapsed: [],
    preview: null,

    refresh: async () => {
      try {
        const snapshot = await call<Snapshot>('mail.snapshot')
        const first = !get().loaded
        set({ ...snapshot, loaded: true })
        const nav = get().nav
        if (nav.kind === 'folder' && !snapshot.folders.some((folder) => folder.id === nav.id)) set({ nav: { kind: 'unified' } })
        if (first && snapshot.settings.accounts.length === 0) set({ screen: 'settings' })
        await get().reloadList()
        // A message opened before its body arrived is read again once it has.
        const { opened, selected } = get()
        if (opened && !opened.loaded && selected === opened.detail.id) {
          const again = await call<Opened>('mail.open', { id: selected })
          if (again.loaded && get().selected === selected) set({ opened: again })
        }
      } catch (error) {
        if (!get().loaded) fail(error)
      }
    },

    reloadList: async () => {
      const nav = get().nav
      if (nav.kind === 'drafts' || nav.kind === 'outbox') return set({ messages: [] })
      const args = listArgs()
      const messages = await call<Summary[]>('mail.list', args)
      // Only the answer to the newest question is shown.
      if (JSON.stringify(args) !== JSON.stringify(listArgs())) return
      set((state) => {
        const fresh = state.opened && messages.find((message) => message.id === state.opened?.detail.id)
        return { messages, opened: state.opened && fresh ? { ...state.opened, detail: { ...state.opened.detail, ...fresh } } : state.opened }
      })
    },

    navigate: (nav) => {
      const same = JSON.stringify(nav) === JSON.stringify(get().nav)
      set({ screen: 'mail', nav })
      if (!same) set({ category: 'Primary', limit: PAGE, search: '', selected: null, opened: null, messages: [] })
      get().reloadList().catch(fail)
    },
    showScreen: (screen) => set({ screen }),
    setFilter: (filter) => {
      set({ filter })
      get().reloadList().catch(fail)
    },
    setCategoryTab: (category) => {
      set({ category, selected: null, opened: null, limit: PAGE })
      get().reloadList().catch(fail)
    },
    setSearch: (search) => {
      set({ search })
      clearTimeout(searchTimer)
      searchTimer = setTimeout(() => get().reloadList().catch(fail), 180)
    },
    setEverywhere: (everywhere) => {
      set({ everywhere })
      get().reloadList().catch(fail)
    },
    loadMore: () => {
      set((state) => ({ limit: state.limit + PAGE }))
      get().reloadList().catch(fail)
    },

    select: async (id) => {
      if (get().selected === id && get().opened) return
      set({ selected: id, opened: null, images: NO_IMAGES, preview: null })
      try {
        const opened = await call<Opened>('mail.open', { id })
        if (get().selected !== id) return
        const original = opened.trusted && opened.original !== undefined
        set({ opened, mode: original ? 'original' : 'simplified' })
        patch([id], { seen: opened.detail.seen })
        if (original && opened.original!.remoteImages > 0) void get().showImages(false)
      } catch (error) {
        if (get().selected === id) set({ selected: null })
        fail(error)
      }
    },

    step: (by) => {
      const { messages, selected } = get()
      if (messages.length === 0) return
      const at = messages.findIndex((message) => message.id === selected)
      const next = messages[at < 0 ? 0 : Math.max(0, Math.min(messages.length - 1, at + by))]
      if (next.id !== selected) void get().select(next.id)
    },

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
        while (next < count && get().selected === id) {
          const index = next++
          try {
            urls[index] = (await call<{ url: string }>('mail.image', { id, index })).url
          } catch {
            failed++
          }
          if (get().selected === id) set((state) => ({ images: { ...state.images, done: state.images.done + 1, failed } }))
        }
      }
      await Promise.all(Array.from({ length: Math.min(6, count) }, worker))
      if (get().selected === id) set({ images: { state: 'shown', done: count, failed, urls } })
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
      if (ids.length === 0) return
      patch(ids, { seen })
      void act('markSeen', { ids, seen })
    },
    flag: (id, flagged) => {
      patch([id], { flagged })
      void act('flag', { id, flagged })
    },
    archive: (id) => {
      leave(id)
      void act('archive', { id }, 'Archived')
    },
    remove: (id) => {
      leave(id)
      void act('delete', { id }, 'Deleted')
    },
    junk: (id) => {
      const message = get().messages.find((entry) => entry.id === id) ?? get().opened?.detail
      if (message && !get().folders.some((folder) => folder.account === message.account && folder.role === 'junk')) {
        return toast('info', 'This account has no Junk folder.')
      }
      leave(id)
      void act('junk', { id }, 'Moved to Junk')
    },
    moveTo: (id, folder) => {
      const name = get().folders.find((entry) => entry.id === folder)?.name ?? 'the folder'
      leave(id)
      void act('move', { id, folder }, `Moved to ${name}`)
    },
    setSenderCategory: (id, category) => {
      if (inboxSplit(get()) && get().category !== category) leave(id)
      call<{ sender: string } | null>('mail.setCategory', { id, category })
        .then((reply) => reply && toast('ok', `Mail from ${reply.sender} now goes to ${category}`))
        .catch(fail)
    },
    markAllRead: () => {
      const unread = get()
        .messages.filter((message) => !message.seen)
        .map((message) => message.id)
      get().seen(unread, true)
      toast('ok', `Marked ${unread.length} as read`)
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
  if (!store.messages.some((message) => message.id === id)) {
    useMail.setState({ nav: { kind: 'unified' }, filter: 'all', search: '', screen: 'mail' })
    await store.reloadList().catch(fail)
  }
  useMail.setState({ screen: 'mail' })
  await useMail.getState().select(id)
}
