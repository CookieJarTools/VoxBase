import { useVirtualizer } from '@tanstack/react-virtual'
import { useEffect, useRef, type MouseEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { hueOf } from '../../lib/format'
import { Icon } from '../../shell/Icon'
import { confirm, menuAt, useShell, type MenuEntry } from '../../shell/store'
import { initial, shortDate, thousands } from './format'
import { accountLabel, downloadScope, inboxSplit, navTitle, senderOf, useMail } from './store'
import type { Filter, Summary } from './types'

const ROW = 60
const OPERATORS = 'Narrow a search with from:ann  to:bob  subject:invoice  is:unread  is:flagged  has:attachment'
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['unread', 'Unread'],
  ['flagged', 'Flagged'],
  ['attachments', 'Attachments']
]

/** What can be done with one message, for its row's menu and the reader's. */
export function messageMenu(message: Summary, at: { x: number; y: number }): MenuEntry[] {
  const store = useMail.getState()
  const target = message.category === 'Primary' ? 'Other' : 'Primary'
  const folders = store.folders.filter((folder) => folder.account === message.account && folder.id !== message.folder && folder.role !== 'all' && folder.role !== 'flagged')
  const menu: MenuEntry[] = [
    { label: 'Reply', icon: 'reply', run: () => void store.reply(message.id, false) },
    { label: 'Reply all', icon: 'reply', run: () => void store.reply(message.id, true) },
    { label: 'Forward', icon: 'arrowRight', run: () => void store.forward(message.id) },
    'divider',
    { label: message.seen ? 'Mark as unread' : 'Mark as read', icon: 'mail', run: () => store.seen([message.id], !message.seen) },
    { label: message.flagged ? 'Remove flag' : 'Flag', icon: 'flag', run: () => store.flag(message.id, !message.flagged) },
    { label: 'Archive', icon: 'archive', run: () => store.archive(message.id) },
    { label: 'Move to Junk', icon: 'alert', run: () => store.junk(message.id) }
  ]
  if (store.settings.splitInbox) menu.push({ label: `Move sender to ${target}`, icon: 'layers', run: () => store.setSenderCategory(message.id, target) })
  if (folders.length > 0) {
    menu.push({
      label: 'Move to folder…',
      icon: 'folder',
      // The shell's menu has one level, so the folders open as a menu of their own in the same place.
      run: () =>
        setTimeout(() =>
          useShell.getState().openMenu(
            at.x,
            at.y,
            folders.map((folder) => ({ label: folder.name, icon: 'folder' as const, run: () => store.moveTo(message.id, folder.id) }))
          )
        )
    })
  }
  menu.push('divider', { label: 'Delete', icon: 'trash', danger: true, run: () => store.remove(message.id) })
  return menu
}

export function openMessageMenu(event: MouseEvent, message: Summary) {
  const rect = event.currentTarget.getBoundingClientRect()
  const at = event.type === 'contextmenu' ? { x: event.clientX, y: event.clientY } : { x: rect.right, y: rect.bottom + 4 }
  menuAt(event, messageMenu(message, at))
}

export function ListPane() {
  const nav = useMail((s) => s.nav)
  const title = useMail(navTitle)
  const split = useMail(inboxSplit)
  const category = useMail((s) => s.category)
  const filter = useMail((s) => s.filter)
  const search = useMail((s) => s.search)
  const everywhere = useMail((s) => s.everywhere)
  const count = useMail((s) => s.messages.length)
  const busy = useMail((s) => s.statuses.some((status) => status.state === 'syncing' || status.state === 'connecting'))
  const store = useMail.getState()
  const mailbox = nav.kind !== 'drafts' && nav.kind !== 'outbox'

  return (
    <div className="pane mail-list-pane">
      <div className="bar">
        <div className="bar-title">
          {title}
          {mailbox && count > 0 && <small>{thousands(count)}</small>}
        </div>
        <div className="bar-spacer" />
        <button className="icon-btn" title="Check for new mail (F5)" onClick={() => store.sync()}>
          <Icon name="refresh" size={16} className={busy ? 'mail-spin' : ''} />
        </button>
        <button className="btn btn-primary btn-sm" title="New message (C)" onClick={() => void store.compose()}>
          <Icon name="edit" size={14} />
          Write
        </button>
      </div>
      {mailbox && (
        <div className="mail-tools">
          <label className="search mail-search" title={OPERATORS}>
            <Icon name="search" size={14} />
            <input
              data-mail-search
              value={search}
              placeholder="Search mail"
              spellCheck={false}
              onChange={(event) => store.setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return
                store.setSearch('')
                event.currentTarget.blur()
              }}
            />
            {search && (
              <button className="icon-btn mail-clear" title="Clear the search" onClick={() => store.setSearch('')}>
                <Icon name="close" size={12} />
              </button>
            )}
          </label>
          {search.trim() ? (
            <div className="segmented" role="tablist" aria-label="Where to search">
              <button className={everywhere ? 'on' : ''} onClick={() => store.setEverywhere(true)}>
                Everywhere
              </button>
              <button className={everywhere ? '' : 'on'} onClick={() => store.setEverywhere(false)}>
                This folder
              </button>
            </div>
          ) : (
            split && (
              <div className="segmented" role="tablist" aria-label="Part of the inbox">
                <button className={category === 'Primary' ? 'on' : ''} onClick={() => store.setCategoryTab('Primary')}>
                  Primary
                </button>
                <button className={category === 'Other' ? 'on' : ''} onClick={() => store.setCategoryTab('Other')}>
                  Other
                </button>
              </div>
            )
          )}
          <div className="mail-filters" role="tablist" aria-label="Filter">
            {FILTERS.map(([id, label]) => (
              <button key={id} className={`mail-filter ${filter === id ? 'on' : ''}`} onClick={() => store.setFilter(id)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {nav.kind === 'drafts' ? <Drafts /> : nav.kind === 'outbox' ? <Outbox /> : <Messages />}
    </div>
  )
}

function Messages() {
  const messages = useMail((s) => s.messages)
  const selected = useMail((s) => s.selected)
  const limit = useMail((s) => s.limit)
  const loaded = useMail((s) => s.loaded)
  const scroller = useRef<HTMLDivElement>(null)
  const virtual = useVirtualizer({ count: messages.length, getScrollElement: () => scroller.current, estimateSize: () => ROW, overscan: 10 })

  // Keeps the selected row in view when it is moved with the keyboard.
  useEffect(() => {
    const index = useMail.getState().messages.findIndex((message) => message.id === selected)
    if (index >= 0) virtual.scrollToIndex(index, { align: 'auto' })
  }, [selected, virtual])

  if (loaded && messages.length === 0) {
    return (
      <div className="scroll">
        <Nothing />
        <Older />
      </div>
    )
  }
  return (
    <div className="scroll" ref={scroller} role="list">
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {virtual.getVirtualItems().map((item) => (
          <Row key={messages[item.index].id} message={messages[item.index]} top={item.start} selected={messages[item.index].id === selected} />
        ))}
      </div>
      {messages.length >= limit && (
        <div className="mail-more">
          <button className="btn btn-ghost btn-sm" onClick={() => useMail.getState().loadMore()}>
            Show more
          </button>
        </div>
      )}
      <Older />
    </div>
  )
}

function Row({ message, top, selected }: { message: Summary; top: number; selected: boolean }) {
  const store = useMail.getState()
  const many = useMail((s) => s.settings.accounts.length > 1 && s.nav.kind !== 'folder')
  const account = useMail((s) => (many ? s.settings.accounts.find((entry) => entry.id === message.account) : undefined))
  const sender = senderOf(message)
  const stop = (run: () => void) => (event: MouseEvent) => {
    event.stopPropagation()
    run()
  }
  return (
    <div
      role="listitem"
      data-mail={message.id}
      className={`mail-row ${selected ? 'selected' : ''} ${message.seen ? '' : 'unread'}`}
      style={{ transform: `translateY(${top}px)` }}
      onClick={() => void store.select(message.id)}
      onContextMenu={(event) => openMessageMenu(event, message)}
    >
      <span className="mail-unread-dot" aria-label={message.seen ? undefined : 'Unread'} />
      <span className="avatar mail-avatar" style={{ ['--h' as string]: hueOf(message.fromAddr || sender) }}>
        {initial(sender)}
      </span>
      <div className="mail-row-main">
        <div className="mail-row-top">
          <span className="mail-row-from">{sender}</span>
          {account && <span className="mail-row-account">{accountLabel(account)}</span>}
          <span className="mail-row-marks">
            {message.answered && <Icon name="reply" size={12} />}
            {message.attachments && <Icon name="paperclip" size={12} />}
            {message.flagged && <Icon name="flag" size={12} filled className="mail-flagged" />}
          </span>
          <span className="mail-row-date">{shortDate(message.date)}</span>
        </div>
        <div className="mail-row-sub">
          <span className="mail-row-subject">{message.subject || '(no subject)'}</span>
          <span className="mail-row-snippet">{message.snippet}</span>
        </div>
      </div>
      <div className="mail-row-actions">
        <button className="icon-btn" title="Archive (E)" onClick={stop(() => store.archive(message.id))}>
          <Icon name="archive" size={14} />
        </button>
        <button className="icon-btn" title="Delete" onClick={stop(() => store.remove(message.id))}>
          <Icon name="trash" size={14} />
        </button>
        <button className="icon-btn" title={message.flagged ? 'Remove flag (S)' : 'Flag (S)'} onClick={stop(() => store.flag(message.id, !message.flagged))}>
          <Icon name="flag" size={14} filled={message.flagged} />
        </button>
        <button className="icon-btn" title={message.seen ? 'Mark as unread (U)' : 'Mark as read (U)'} onClick={stop(() => store.seen([message.id], !message.seen))}>
          <Icon name={message.seen ? 'mail' : 'check'} size={14} />
        </button>
      </div>
    </div>
  )
}

function Nothing() {
  const search = useMail((s) => s.search)
  const filter = useMail((s) => s.filter)
  const accounts = useMail((s) => s.settings.accounts.length)
  const syncing = useMail((s) => s.statuses.some((status) => status.state !== 'idle' && status.state !== 'error'))
  const store = useMail.getState()
  if (accounts === 0) {
    return (
      <div className="empty">
        <Icon name="mail" size={28} className="empty-art" />
        <h2>No mail accounts yet</h2>
        <p>Add one to read and send mail here.</p>
        <div className="empty-actions">
          <button className="btn btn-primary" onClick={() => store.setAccountDialog({ account: null })}>
            Add account
          </button>
        </div>
      </div>
    )
  }
  if (search.trim() || filter !== 'all') {
    return (
      <div className="empty">
        <Icon name="search" size={28} className="empty-art" />
        <h2>Nothing matches</h2>
        <p>{search.trim() ? 'Try fewer words, or download older mail below to search further back.' : 'No messages here fit this filter.'}</p>
      </div>
    )
  }
  return (
    <div className="empty">
      <Icon name="inbox" size={28} className="empty-art" />
      <h2>{syncing ? 'Downloading your mail' : 'Nothing here'}</h2>
      <p>{syncing ? 'Messages appear as they arrive.' : 'This folder is empty.'}</p>
    </div>
  )
}

/** Offers the older mail still on the server for the folders in view. */
function Older() {
  // The scope is worked out afresh each time, so it is compared by what is in it.
  const folders = useMail(useShallow(downloadScope))
  const many = folders.length > 1
  const waiting = folders.reduce((sum, folder) => sum + folder.onServerOnly, 0)
  const downloading = folders.reduce((sum, folder) => sum + folder.downloading, 0)
  const store = useMail.getState()
  if (waiting === 0) return null
  if (downloading > 0) {
    return (
      <div className="mail-more">
        <Icon name="spinner" size={14} className="mail-spin" />
        <span>Downloading {thousands(downloading)} older emails…</span>
        {downloading < waiting && (
          <button className="btn btn-ghost btn-sm" onClick={() => store.downloadOlder(true)}>
            Download all {thousands(waiting)}
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="mail-more">
      <span>{thousands(waiting)} older emails are still on the server.</span>
      <button className="btn btn-sm" onClick={() => store.downloadOlder(false)}>
        {many ? 'Download 500 more from each' : 'Download 500 more'}
      </button>
      <button className="btn btn-ghost btn-sm" onClick={() => store.downloadOlder(true)}>
        Download all
      </button>
    </div>
  )
}

function Drafts() {
  const drafts = useMail((s) => s.drafts)
  const store = useMail.getState()
  if (drafts.length === 0) {
    return (
      <div className="scroll">
        <div className="empty">
          <Icon name="file" size={28} className="empty-art" />
          <h2>No drafts</h2>
          <p>A message you close before sending is kept here.</p>
        </div>
      </div>
    )
  }
  return (
    <div className="scroll" role="list">
      {drafts.map((saved) => (
        <div key={saved.id} role="listitem" className="mail-row mail-row-static" onClick={() => store.openDraft(saved)}>
          <span className="mail-unread-dot" />
          <span className="avatar mail-avatar" style={{ ['--h' as string]: hueOf(saved.draft.to || 'draft') }}>
            {initial(saved.draft.to || 'D')}
          </span>
          <div className="mail-row-main">
            <div className="mail-row-top">
              <span className="mail-row-from">{saved.draft.to || 'No recipient yet'}</span>
              <span className="mail-row-date">{shortDate(saved.updated)}</span>
            </div>
            <div className="mail-row-sub">
              <span className="mail-row-subject">{saved.draft.subject || '(no subject)'}</span>
              <span className="mail-row-snippet">{saved.draft.body.trim().slice(0, 160)}</span>
            </div>
          </div>
          <div className="mail-row-actions">
            <button
              className="icon-btn"
              title="Delete draft"
              onClick={async (event) => {
                event.stopPropagation()
                const ok = await confirm({ title: 'Delete this draft?', message: "It can't be brought back.", confirm: 'Delete draft', danger: true })
                if (ok) store.deleteDraft(saved.id)
              }}
            >
              <Icon name="trash" size={14} />
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}

function Outbox() {
  const outbox = useMail((s) => s.outbox)
  const store = useMail.getState()
  if (outbox.length === 0) {
    return (
      <div className="scroll">
        <div className="empty">
          <Icon name="send" size={28} className="empty-art" />
          <h2>Nothing waiting to send</h2>
          <p>Messages wait here for a moment so you can take them back, and stay if they can't be sent.</p>
        </div>
      </div>
    )
  }
  return (
    <div className="scroll" role="list">
      {outbox.map((message) => (
        <div key={message.id} role="listitem" className="mail-row mail-row-static mail-outgoing">
          <span className="mail-unread-dot" />
          <span className="avatar mail-avatar" style={{ ['--h' as string]: hueOf(message.recipients[0] ?? '') }}>
            {initial(message.recipients[0] ?? '?')}
          </span>
          <div className="mail-row-main">
            <div className="mail-row-top">
              <span className="mail-row-from">{message.recipients.join(', ')}</span>
              <span className={`chip ${message.state === 'failed' ? 'chip-danger' : 'chip-faint'}`}>
                {message.state === 'failed' ? "Couldn't send" : message.state === 'sending' ? 'Sending' : 'Waiting'}
              </span>
            </div>
            <div className="mail-row-sub">
              <span className="mail-row-subject">{message.subject}</span>
              <span className="mail-row-snippet" title={message.error ?? undefined}>
                {message.error ?? ''}
              </span>
            </div>
          </div>
          <div className="mail-outgoing-actions">
            {message.state === 'failed' && (
              <button className="btn btn-sm" onClick={() => store.retrySend(message.id)}>
                Retry
              </button>
            )}
            {message.state !== 'sending' && (
              <button className="btn btn-ghost btn-sm" title="Take it back and carry on writing" onClick={() => void store.undoSend(message.id)}>
                {message.state === 'failed' ? 'Edit' : 'Undo send'}
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
