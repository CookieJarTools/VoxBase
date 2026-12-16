import { useEffect } from 'react'
import { call } from '../../lib/backend'
import { registerLinkKind, type LinkInfo } from '../../shell/links'
import type { ModuleDef, PaletteCommand } from '../../shell/modules'
import './mail.css'
import { Nav } from './Nav'
import { accountLabel, inboxSplit, startMail, useMail } from './store'
import type { Opened, Summary } from './types'
import { View } from './View'

function focusSearch() {
  useMail.getState().showScreen('mail')
  // The field may only just have been put back on screen.
  setTimeout(() => document.querySelector<HTMLInputElement>('[data-mail-search]')?.focus())
}

const READ_KEYS: Record<string, boolean | undefined> = { u: undefined, I: true, U: false }

/** Postie's shortcuts. The shell only calls this while no text field has focus. */
function onKey(event: KeyboardEvent): boolean {
  const store = useMail.getState()
  if (store.composer || store.accountDialog || store.preview) return false
  if (event.key === 'F5') {
    store.sync()
    return true
  }
  if (event.ctrlKey || event.metaKey || event.altKey || store.screen !== 'mail') return false
  const id = store.selected
  const open = store.opened?.detail
  switch (event.key) {
    case 'j':
    case 'ArrowDown':
      store.step(1)
      return true
    case 'k':
    case 'ArrowUp':
      store.step(-1)
      return true
    case 'c':
      void store.compose()
      return true
    case '/':
      focusSearch()
      return true
    case 'Escape':
      if (store.picked.length > 0) {
        store.clearPicked()
        return true
      }
      if (!store.search) return false
      store.setSearch('')
      return true
    case 'A':
      void store.markAllRead()
      return true
  }
  // Read or unread: the ticked messages, or else the open one. U turns them over; Shift+I and Shift+U set them.
  if (event.key in READ_KEYS && (id !== null || store.picked.length > 0)) {
    store.seenTargets(READ_KEYS[event.key])
    return true
  }
  if (id === null) return false
  switch (event.key) {
    case 'e':
      store.archive(id)
      return true
    case 'Delete':
    case 'Backspace':
    case '#':
      store.remove(id)
      return true
    // Through the messages of the open conversation; J and K move between conversations.
    case 'n':
      store.stepMessage(1)
      return true
    case 'p':
      store.stepMessage(-1)
      return true
    case 'r':
      void store.reply(id, false)
      return true
    case 'a':
      void store.reply(id, true)
      return true
    case 'f':
      void store.forward(id)
      return true
    case 's':
      if (open) store.flag(id, !open.flagged)
      return true
    case 'x':
      store.pick(id)
      return true
  }
  return false
}

/** What Postie had on its own Ctrl+K menu. */
function commands(): PaletteCommand[] {
  const store = useMail.getState()
  const list: PaletteCommand[] = []
  const open = store.screen === 'mail' ? store.opened?.detail : undefined
  const picked = store.picked.length
  if (store.screen === 'mail' && picked > 0) {
    list.push(
      { label: `Mark ${picked} selected as read`, hint: 'Shift+I', icon: 'check', run: () => store.seenTargets(true) },
      { label: `Mark ${picked} selected as unread`, hint: 'Shift+U', icon: 'mail', run: () => store.seenTargets(false) },
      { label: 'Clear selection', hint: 'Esc', icon: 'close', run: () => store.clearPicked() }
    )
  }
  if (open) {
    const id = open.id
    const target = open.category === 'Primary' ? 'Other' : 'Primary'
    list.push(
      { label: 'Reply', hint: 'R', icon: 'reply', run: () => void store.reply(id, false) },
      { label: 'Reply all', hint: 'A', icon: 'reply', run: () => void store.reply(id, true) },
      { label: 'Forward', hint: 'F', icon: 'arrowRight', run: () => void store.forward(id) },
      { label: 'Archive message', hint: 'E', icon: 'archive', run: () => store.archive(id) },
      { label: 'Delete message', hint: 'Delete', icon: 'trash', run: () => store.remove(id) },
      { label: open.seen ? 'Mark as unread' : 'Mark as read', hint: 'U', icon: 'mail', run: () => store.seen([id], !open.seen) },
      { label: open.flagged ? 'Remove flag' : 'Flag message', hint: 'S', icon: 'flag', run: () => store.flag(id, !open.flagged) },
      { label: 'Move to Junk', icon: 'alert', run: () => store.junk(id) }
    )
    if ((store.thread?.messages.length ?? 0) > 1) {
      list.push(
        { label: 'Next message in this conversation', hint: 'N', icon: 'arrowDown', run: () => store.stepMessage(1) },
        { label: 'Previous message in this conversation', hint: 'P', icon: 'arrowUp', run: () => store.stepMessage(-1) },
        { label: 'Expand all messages', icon: 'layers', run: () => store.expandAll() }
      )
    }
    if (store.settings.splitInbox) list.push({ label: `Move sender to ${target}`, icon: 'layers', run: () => store.setSenderCategory(id, target) })
  }
  list.push(
    { label: 'Write a message', hint: 'C', icon: 'edit', run: () => void store.compose() },
    { label: 'Search mail', hint: '/', icon: 'search', run: focusSearch },
    { label: 'Check for new mail', hint: 'F5', icon: 'refresh', run: () => store.sync() },
    { label: 'Mark all as read', hint: 'Shift+A', icon: 'check', run: () => void store.markAllRead() },
    { label: 'Go to All inboxes', icon: 'inbox', run: () => store.navigate({ kind: 'unified' }) },
    { label: 'Go to Flagged', icon: 'flag', run: () => store.navigate({ kind: 'flagged' }) }
  )
  if (inboxSplit(store)) {
    list.push(
      { label: 'Show Primary', icon: 'inbox', run: () => store.setCategoryTab('Primary') },
      { label: 'Show Other', icon: 'layers', run: () => store.setCategoryTab('Other') }
    )
  }
  if (store.drafts.length > 0) list.push({ label: 'Go to Drafts', icon: 'file', run: () => store.navigate({ kind: 'drafts' }) })
  if (store.outbox.length > 0) list.push({ label: 'Go to Outbox', icon: 'clock', run: () => store.navigate({ kind: 'outbox' }) })
  const quiet = store.settings.doNotDisturb
  list.push(
    { label: quiet ? 'Turn mail notices back on' : 'Do not disturb', icon: 'eye', run: () => store.saveSettings({ doNotDisturb: !quiet }) },
    { label: 'Mail settings', icon: 'settings', run: () => store.showScreen('settings') },
    {
      label: 'Add mail account',
      icon: 'plus',
      run: () => {
        store.showScreen('settings')
        store.setAccountDialog({ account: null })
      }
    }
  )
  const many = store.settings.accounts.length > 1
  for (const folder of store.folders) {
    if (folder.role === 'all' || folder.role === 'flagged') continue
    const account = store.settings.accounts.find((entry) => entry.id === folder.account)
    list.push({ label: `Go to ${folder.name}`, hint: many && account ? accountLabel(account) : undefined, icon: 'folder', run: () => store.navigate({ kind: 'folder', id: folder.id }) })
  }
  return list
}

/** Unread mail in the inboxes: Primary only when they are split. */
function useBadge(): number {
  useEffect(startMail, [])
  return useMail((s) => s.unread)
}

const mailInfo = (message: Summary): LinkInfo => ({ ref: `mail:${message.id}`, title: message.subject || '(no subject)', hint: message.fromName || message.fromAddr, icon: 'mail' })

// An email is `mail:<id>`, so an issue or a note can point at the message it came from.
registerLinkKind({
  kind: 'mail',
  label: 'Mail',
  icon: 'mail',
  describe: async (id) => {
    const listed = useMail.getState().messages.find((message) => String(message.id) === id)
    if (listed) return mailInfo(listed)
    try {
      return mailInfo((await call<Opened>('mail.open', { id: Number(id) })).detail)
    } catch {
      // Deleted, or moved out of what has been downloaded.
      return null
    }
  },
  open: async (id) => {
    startMail()
    useMail.getState().showScreen('mail')
    await useMail.getState().select(Number(id))
  },
  // The messages in the list that is showing, so the one being read can be linked to.
  search: async (query) => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return useMail
      .getState()
      .messages.filter((message) => words.every((word) => `${message.subject} ${message.fromName} ${message.fromAddr}`.toLowerCase().includes(word)))
      .slice(0, 10)
      .map(mailInfo)
  }
})

// A `mailto:` link from anywhere, including one VoxBase was started with, opens a new message.
registerLinkKind({
  kind: 'mailto',
  label: 'Addresses',
  icon: 'mail',
  describe: async (id) => ({ ref: `mailto:${id}`, title: id.split('?', 1)[0], icon: 'mail' }),
  open: async (id) => {
    startMail()
    useMail.getState().showScreen('mail')
    await useMail.getState().composeLink(`mailto:${id}`)
  }
})

const module: ModuleDef = {
  id: 'mail',
  label: 'Mail',
  icon: 'mail',
  View,
  Nav,
  useBadge,
  commands,
  onKey
}

export default module
