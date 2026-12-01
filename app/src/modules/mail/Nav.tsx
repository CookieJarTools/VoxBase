import { useEffect } from 'react'
import { ago } from '../../lib/format'
import { Icon, type IconName } from '../../shell/Icon'
import { menuAt } from '../../shell/store'
import { accountLabel, startMail, useMail } from './store'
import type { Account, Folder, Nav as Where, Role, Status } from './types'

const ROLE_ICON: Record<Role, IconName> = {
  inbox: 'inbox',
  drafts: 'file',
  sent: 'send',
  archive: 'archive',
  junk: 'alert',
  trash: 'trash',
  all: 'layers',
  flagged: 'flag',
  '': 'folder'
}

const same = (a: Where, b: Where) => a.kind === b.kind && ('id' in a ? a.id : 0) === ('id' in b ? b.id : 0)

/** What an account is doing, for the dot beside its name. */
function statusOf(status: Status | undefined): { text: string; tone: 'ok' | 'busy' | 'error' | 'wait' } {
  if (!status) return { text: 'Waiting to connect', tone: 'wait' }
  if (status.state === 'error') return { text: status.error ?? "Can't connect", tone: 'error' }
  if (status.state === 'idle') return { text: 'Up to date', tone: 'ok' }
  return { text: status.state === 'connecting' ? 'Connecting' : 'Syncing', tone: 'busy' }
}

/** One line on how up to date everything is, as Postie had at the foot of its sidebar. */
function syncLine(statuses: Status[], accounts: number): string {
  if (accounts === 0) return ''
  const failing = statuses.filter((status) => status.state === 'error').length
  if (failing > 0) return failing === 1 ? "One account can't connect" : `${failing} accounts can't connect`
  if (statuses.some((status) => status.state === 'syncing' || status.state === 'connecting')) return 'Syncing…'
  const latest = Math.max(0, ...statuses.map((status) => status.at))
  return latest ? `Up to date · ${ago(latest * 1000)}` : 'Waiting to connect'
}

export function Nav() {
  useEffect(startMail, [])
  const nav = useMail((s) => s.nav)
  const screen = useMail((s) => s.screen)
  const settings = useMail((s) => s.settings)
  const folders = useMail((s) => s.folders)
  const statuses = useMail((s) => s.statuses)
  const drafts = useMail((s) => s.drafts)
  const outbox = useMail((s) => s.outbox)
  const unread = useMail((s) => s.unread)
  const collapsed = useMail((s) => s.collapsed)
  const store = useMail.getState()
  const mail = screen === 'mail'

  const link = (target: Where, label: string, icon: IconName, count: number, depth = 0, warn = false) => (
    <button
      key={`${target.kind}-${'id' in target ? target.id : ''}`}
      className={`nav-item ${mail && same(nav, target) ? 'active' : ''}`}
      style={depth ? { paddingLeft: 8 + depth * 14 } : undefined}
      onClick={() => store.navigate(target)}
    >
      <Icon name={icon} size={16} />
      <span className="nav-label">{label}</span>
      <span className={`nav-count ${warn ? 'mail-count-warn' : ''}`}>{count || ''}</span>
    </button>
  )

  const folderLink = (folder: Folder) => {
    // Drafts and the like show how many they hold; everything else shows what is unread.
    const count = folder.role === 'drafts' ? folder.total : folder.role === 'inbox' && settings.splitInbox ? folder.unreadPrimary : folder.unread
    return link({ kind: 'folder', id: folder.id }, folder.name, ROLE_ICON[folder.role], count, folder.depth)
  }

  const accountMenu = (account: Account) => [
    { label: 'Write from this account', icon: 'edit' as const, run: () => void writeFrom(account) },
    { label: 'Edit account', icon: 'settings' as const, run: () => store.setAccountDialog({ account }) }
  ]
  const writeFrom = async (account: Account) => {
    const inbox = folders.find((folder) => folder.account === account.id && folder.role === 'inbox')
    if (inbox) store.navigate({ kind: 'folder', id: inbox.id })
    await store.compose()
  }

  return (
    <>
      {link({ kind: 'unified' }, 'All inboxes', 'inbox', unread)}
      {link({ kind: 'flagged' }, 'Flagged', 'flag', 0)}
      {drafts.length > 0 && link({ kind: 'drafts' }, 'Drafts', 'file', drafts.length)}
      {outbox.length > 0 && link({ kind: 'outbox' }, 'Outbox', 'clock', outbox.length, 0, outbox.some((message) => message.state === 'failed'))}

      {settings.accounts.map((account) => {
        const status = statusOf(statuses.find((entry) => entry.account === account.id))
        const closed = collapsed.includes(account.id)
        return (
          <div key={account.id}>
            <div className="nav-heading mail-account" title={`${accountLabel(account)}\n${status.text}`} onContextMenu={(event) => menuAt(event, accountMenu(account))}>
              <button className="mail-account-name" onClick={() => store.toggleAccount(account.id)} aria-expanded={!closed}>
                <Icon name={closed ? 'chevron' : 'chevronDown'} size={12} />
                <span className="nav-label">{accountLabel(account)}</span>
              </button>
              <span className={`mail-status mail-status-${status.tone}`} />
            </div>
            {!closed &&
              folders
                .filter((folder) => folder.account === account.id && folder.role !== 'all' && folder.role !== 'flagged')
                .map(folderLink)}
            {!closed && status.tone === 'error' && <div className="mail-nav-error">{status.text}</div>}
          </div>
        )
      })}

      <div className="nav-foot">
        <div className="nav-heading mail-sync-line">{syncLine(statuses, settings.accounts.length)}</div>
        <button className={`nav-item ${screen === 'settings' ? 'active' : ''}`} onClick={() => store.showScreen('settings')}>
          <Icon name="settings" size={16} />
          <span className="nav-label">Mail settings</span>
        </button>
      </div>
    </>
  )
}
