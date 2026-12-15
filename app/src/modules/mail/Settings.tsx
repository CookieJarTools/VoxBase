import { useEffect, useRef, useState, type ReactNode } from 'react'
import { call, listen, messageOf } from '../../lib/backend'
import { ago, hueOf } from '../../lib/format'
import { Icon } from '../../shell/Icon'
import { confirm, fail, toast } from '../../shell/store'
import { initial } from './format'
import { accountLabel, openLink, useMail } from './store'
import type { Account, Auth, Guess, SecretStore, Security, Server, Settings as MailSettings, Status } from './types'

const SHORTCUTS: [string, string][] = [
  ['Next / previous message', 'J / K'],
  ['Archive', 'E'],
  ['Delete', 'Delete'],
  ['Reply / reply all / forward', 'R / A / F'],
  ['Flag', 'S'],
  ['Mark read or unread', 'U'],
  ['New message', 'C'],
  ['Send', 'Ctrl+Enter'],
  ['Search', '/'],
  ['Check for new mail', 'F5'],
  ['Every mail command', 'Ctrl+K']
]

function Toggle({ title, note, value, onChange }: { title: string; note: string; value: boolean; onChange(value: boolean): void }) {
  return (
    <button className="switch-row" role="switch" aria-checked={value} onClick={() => onChange(!value)}>
      <span className="text">
        {title}
        <small>{note}</small>
      </span>
      <span className={`switch ${value ? 'on' : ''}`} />
    </button>
  )
}

function Choice({ title, note, value, options, onChange }: { title: string; note: string; value: number; options: [number, string][]; onChange(value: number): void }) {
  return (
    <div className="switch-row mail-choice">
      <span className="text">
        {title}
        <small>{note}</small>
      </span>
      <div className="segmented" role="radiogroup" aria-label={title}>
        {options.map(([option, label]) => (
          <button key={option} role="radio" aria-checked={value === option} className={value === option ? 'on' : ''} onClick={() => onChange(option)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-section mail-settings-section">
      <h2>{title}</h2>
      <div className="mail-settings-rows">{children}</div>
    </section>
  )
}

function statusText(account: Account, status: Status | undefined): { text: string; error: boolean } {
  if (!status) return { text: `${account.email} · waiting to connect`, error: false }
  if (status.state === 'error') return { text: status.error ?? "Can't connect", error: true }
  if (status.state === 'idle') return { text: `${account.email} · synced ${ago(status.at * 1000)}`, error: false }
  return { text: `${account.email} · syncing`, error: false }
}

export function SettingsScreen() {
  const settings = useMail((s) => s.settings)
  const conversations = useMail((s) => s.conversations)
  const statuses = useMail((s) => s.statuses)
  const shared = useMail((s) => s.shared)
  const dataDir = useMail((s) => s.dataDir)
  const store = useMail.getState()
  const [secrets, setSecrets] = useState<SecretStore | null>(null)
  const accounts = settings.accounts
  const save = (change: Partial<MailSettings>) => store.saveSettings(change)

  // Asking where secrets are kept can make the system keyring ask to be unlocked, so it waits for an account.
  const hasAccounts = accounts.length > 0
  useEffect(() => {
    if (hasAccounts) call<SecretStore>('mail.secretStore').then(setSecrets).catch(fail)
  }, [hasAccounts])

  const remove = async (account: Account) => {
    const ok = await confirm({
      title: `Remove ${accountLabel(account)}?`,
      message: shared
        ? 'The account is shared with Postie, so it is removed there too, along with its saved sign-in. Its mail is removed from VoxBase. Nothing is deleted from the server.'
        : 'Its mail is removed from this computer and its saved sign-in is forgotten. Nothing is deleted from the server.',
      confirm: 'Remove account',
      danger: true
    })
    if (!ok) return
    try {
      await call('mail.removeAccount', { id: account.id })
      store.navigate({ kind: 'unified' })
      store.showScreen('settings')
    } catch (error) {
      fail(error)
    }
    void store.refresh()
  }

  const move = (from: number, to: number) => {
    call('mail.moveAccount', { from, to })
      .then(() => store.refresh())
      .catch(fail)
  }

  return (
    <div className="scroll mail-settings-scroll">
      <div className="settings mail-settings">
        <h1 className="mail-settings-title">Mail settings</h1>

        <Section title="Accounts">
          {shared && (
            <p className="hint mail-shared" title={`${shared.settings}\n${shared.credentials}`}>
              Accounts are shared with Postie: both apps read and write {shared.settings} and the sign-ins beside it.
            </p>
          )}
          {accounts.length === 0 && <p className="hint">No accounts yet. Add one to start getting your mail.</p>}
          {accounts.map((account, index) => {
            const status = statusText(account, statuses.find((entry) => entry.account === account.id))
            return (
              <div key={account.id} className="mail-account-row">
                <span className="avatar" style={{ ['--h' as string]: hueOf(account.email) }}>
                  {initial(accountLabel(account))}
                </span>
                <div className="mail-account-text">
                  <div>{account.name || account.email}</div>
                  <small className={status.error ? 'error-text' : 'hint'} title={status.text}>
                    {status.text}
                  </small>
                </div>
                {accounts.length > 1 && (
                  <>
                    <button className="icon-btn" title="Move up" disabled={index === 0} onClick={() => move(index, index - 1)}>
                      <Icon name="arrowUp" size={14} />
                    </button>
                    <button className="icon-btn" title="Move down" disabled={index === accounts.length - 1} onClick={() => move(index, index + 1)}>
                      <Icon name="arrowDown" size={14} />
                    </button>
                  </>
                )}
                <button className="btn btn-ghost btn-sm" onClick={() => store.setAccountDialog({ account })}>
                  Edit
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => void remove(account)}>
                  Remove
                </button>
              </div>
            )
          })}
          <div className="mail-settings-actions">
            <button className="btn" onClick={() => store.setAccountDialog({ account: null })}>
              <Icon name="plus" size={14} />
              Add account
            </button>
          </div>
        </Section>

        <Section title="Where sign-ins are kept">
          <p className={secrets?.kind === 'file' ? 'banner' : 'hint'}>
            {secrets?.detail ??
              (shared
                ? `Passwords and sign-in tokens are shared with Postie, in ${shared.credentials}, a file only you can read.`
                : "Passwords and sign-in tokens go into your system's credential store (the keyring on Linux, Credential Manager on Windows), never into VoxBase's own settings.")}
          </p>
        </Section>

        <Section title="Notifications">
          <Toggle title="Notify me about new mail" note="A desktop notification for each new message in your inboxes." value={settings.notifications} onChange={(notifications) => save({ notifications })} />
          <Toggle
            title="Show a preview"
            note="Include the first line of the message in the notification."
            value={settings.notificationPreview}
            onChange={(notificationPreview) => save({ notificationPreview })}
          />
          <Toggle title="Do not disturb" note="Pause notifications. Mail keeps syncing." value={settings.doNotDisturb} onChange={(doNotDisturb) => save({ doNotDisturb })} />
        </Section>

        <Section title="Inbox">
          <Toggle
            title="Split into Primary and Other"
            note="People you write to, replies to you and urgent mail stay in Primary. Newsletters, mailing lists and automated mail go to Other. Move any message to teach it a sender."
            value={settings.splitInbox}
            onChange={(splitInbox) => save({ splitInbox })}
          />
          {settings.splitInbox && (
            <Toggle
              title="Notify about Other too"
              note="Off: only mail that lands in Primary gets a notification and counts toward the unread badge."
              value={settings.notifyOther}
              onChange={(notifyOther) => save({ notifyOther })}
            />
          )}
        </Section>

        <Section title="Reading and sending">
          <Toggle
            title="Group messages into conversations"
            note="One row per conversation, with your sent replies in it, so you can see what you've answered. Kept on this computer only."
            value={conversations}
            onChange={(on) => useMail.getState().setConversations(on)}
          />
          <Toggle title="Mark as read when opened" note="Otherwise messages stay unread until you mark them." value={settings.markReadOnOpen} onChange={(markReadOnOpen) => save({ markReadOnOpen })} />
          <Toggle title="Monospace message text" note="Show the text of every message, and what you write, in a fixed-width font." value={settings.monospaceBodies} onChange={(monospaceBodies) => save({ monospaceBodies })} />
          <Choice
            title="Undo send"
            note="How long a sent message waits, so you can take it back."
            value={settings.undoSendSeconds}
            options={[
              [0, 'Off'],
              [5, '5s'],
              [10, '10s'],
              [20, '20s'],
              [30, '30s']
            ]}
            onChange={(undoSendSeconds) => save({ undoSendSeconds })}
          />
        </Section>

        <Section title="Sync">
          <Choice
            title="Check other folders every"
            note="Inboxes update the moment mail arrives; this is for everything else."
            value={settings.syncMinutes}
            options={[
              [2, '2 min'],
              [5, '5 min'],
              [15, '15 min'],
              [30, '30 min']
            ]}
            onChange={(syncMinutes) => save({ syncMinutes })}
          />
          <Choice
            title="First download"
            note="How many of the newest messages of each folder a new account starts with. Older ones download when you ask, at the bottom of a list."
            value={settings.initialMessages}
            options={[
              [200, '200'],
              [400, '400'],
              [1000, '1,000'],
              [2500, '2,500']
            ]}
            onChange={(initialMessages) => save({ initialMessages })}
          />
        </Section>

        <Section title="Keyboard">
          <dl className="mail-shortcuts">
            {SHORTCUTS.map(([what, keys]) => (
              <div key={what}>
                <dt>{what}</dt>
                <dd>
                  <kbd>{keys}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </Section>

        <p className="hint mail-settings-foot">Mail is kept in {dataDir}</p>
      </div>
    </div>
  )
}

const BLANK: Account = {
  id: '',
  name: '',
  email: '',
  username: '',
  auth: 'Password',
  imap: { host: '', port: 993, security: 'Tls' },
  smtp: { host: '', port: 465, security: 'Tls' },
  signature: '',
  notify: true,
  serverSavesSent: false
}

const SECURITY: [Security, string][] = [
  ['Tls', 'TLS'],
  ['StartTls', 'STARTTLS'],
  ['None', 'None']
]

function ServerFields({ label, server, onChange }: { label: string; server: Server; onChange(server: Server): void }) {
  return (
    <div className="field">
      <span className="label">{label}</span>
      <div className="input-row">
        <input className="input" aria-label={`${label} host`} placeholder="mail.example.com" spellCheck={false} value={server.host} onChange={(event) => onChange({ ...server, host: event.target.value })} />
        <input
          className="input mail-port"
          aria-label={`${label} port`}
          inputMode="numeric"
          value={server.port || ''}
          onChange={(event) => onChange({ ...server, port: Number(event.target.value.replace(/\D/g, '').slice(0, 5)) })}
        />
        <select className="input mail-security" aria-label={`${label} encryption`} value={server.security} onChange={(event) => onChange({ ...server, security: event.target.value as Security })}>
          {SECURITY.map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}

/** Adds an account or edits one. The back end tries the sign-in before anything is saved. */
export function AccountDialog() {
  const dialog = useMail((s) => s.accountDialog)
  if (!dialog) return null
  return <AccountForm key={dialog.account?.id ?? 'new'} existing={dialog.account} />
}

function AccountForm({ existing }: { existing: Account | null }) {
  const microsoftAvailable = useMail((s) => s.microsoft)
  const store = useMail.getState()
  const [account, setAccount] = useState<Account>(existing ?? BLANK)
  const [password, setPassword] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [hint, setHint] = useState<{ text: string; preset: string | null } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Servers typed by hand are left alone when the address changes.
  const byHand = useRef(existing !== null)
  const edit = (change: Partial<Account>) => setAccount((now) => ({ ...now, ...change }))
  const close = () => !busy && store.setAccountDialog(null)

  useEffect(() => listen<{ task: string; message: string }>('mail-progress', (progress) => progress.task === 'account' && setBusy((now) => (now === null ? now : progress.message))), [])

  // Fills in the servers from the provider presets as the address is typed.
  const email = account.email.trim()
  useEffect(() => {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return
    const timer = setTimeout(() => {
      call<Guess>('mail.guessServers', { email })
        .then((guess) => {
          setHint(guess.hint ? { text: guess.hint, preset: guess.preset } : null)
          if (byHand.current) return
          setAccount((now) => ({ ...now, imap: guess.imap, smtp: guess.smtp, serverSavesSent: guess.serverSavesSent, auth: guess.auth }))
        })
        .catch(() => undefined)
    }, 250)
    return () => clearTimeout(timer)
  }, [email])

  const setAuth = (auth: Auth) => {
    // Microsoft 365 work accounts live on their own domains, so choosing Microsoft sign-in points the servers at Exchange Online.
    if (auth === 'Microsoft' && !/office365\.com|outlook\.com/.test(account.imap.host)) {
      edit({ auth, imap: { host: 'outlook.office365.com', port: 993, security: 'Tls' }, smtp: { host: 'smtp.office365.com', port: 587, security: 'StartTls' }, serverSavesSent: true })
    } else {
      edit({ auth })
    }
  }

  const submit = async (signInAgain = false) => {
    if (busy) return
    setError(null)
    setBusy(account.auth === 'Microsoft' ? 'Checking…' : 'Signing in…')
    try {
      const saved = await call<{ label: string; added: boolean }>('mail.saveAccount', { account, password, signInAgain })
      setPassword('')
      store.setAccountDialog(null)
      await store.refresh()
      if (saved.added) {
        toast('ok', `${saved.label} added. Downloading your mail now.`)
        store.navigate({ kind: 'unified' })
      } else {
        toast('ok', `Saved ${saved.label}`)
      }
    } catch (failure) {
      setError(messageOf(failure))
    }
    setBusy(null)
  }

  const microsoft = account.auth === 'Microsoft'
  return (
    <div className="overlay" onMouseDown={close}>
      <form
        className="dialog mail-account-dialog"
        role="dialog"
        aria-label={existing ? 'Edit account' : 'Add an account'}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.key === 'Escape' && close()}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <div className="dialog-head">
          <div className="dialog-title">{existing ? 'Edit account' : 'Add an account'}</div>
        </div>
        <div className="dialog-body mail-form">
          <p className="hint">VoxBase signs in over IMAP and SMTP. Most providers want an app password here rather than your usual one.</p>
          <label className="field">
            <span className="label">Email address</span>
            <input className="input" type="email" autoFocus={!existing} placeholder="you@example.com" spellCheck={false} value={account.email} onChange={(event) => edit({ email: event.target.value })} />
          </label>
          <label className="field">
            <span className="label">Your name</span>
            <input className="input" placeholder="As people you email will see it" value={account.name} onChange={(event) => edit({ name: event.target.value })} />
          </label>
          <div className="field">
            <span className="label">Sign in with</span>
            <div className="segmented" role="radiogroup" aria-label="Sign in with">
              <button type="button" role="radio" aria-checked={!microsoft} className={microsoft ? '' : 'on'} onClick={() => setAuth('Password')}>
                Password
              </button>
              <button type="button" role="radio" aria-checked={microsoft} className={microsoft ? 'on' : ''} onClick={() => setAuth('Microsoft')}>
                Microsoft account
              </button>
            </div>
          </div>
          {!microsoft ? (
            <label className="field">
              <span className="label">Password</span>
              <input
                className="input"
                type="password"
                autoComplete="off"
                placeholder={existing ? 'Leave empty to keep the saved one' : 'App password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
          ) : microsoftAvailable ? (
            <p className="hint">Your browser opens to sign in with Microsoft. VoxBase keeps a sign-in token, never your password, and you can revoke it from your Microsoft account.</p>
          ) : (
            <p className="error-text">This build of VoxBase has no Microsoft app ID yet, so it can't sign in to Outlook.</p>
          )}
          {hint && !microsoft && (
            <div className="mail-preset-hint">
              {hint.text}
              {hint.preset === 'Gmail' && (
                <button type="button" className="link" onClick={() => openLink('https://myaccount.google.com/apppasswords')}>
                  Create an app password
                </button>
              )}
            </div>
          )}

          <button type="button" className={`disclosure ${advanced ? 'open' : ''}`} aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            <Icon name="chevron" size={12} />
            Server settings
          </button>
          {advanced && (
            <div className="mail-form" onChange={() => (byHand.current = true)}>
              <ServerFields label="IMAP server" server={account.imap} onChange={(imap) => edit({ imap })} />
              <ServerFields label="SMTP server" server={account.smtp} onChange={(smtp) => edit({ smtp })} />
              <label className="field">
                <span className="label">Username</span>
                <input className="input" placeholder="Usually your email address" spellCheck={false} value={account.username} onChange={(event) => edit({ username: event.target.value })} />
              </label>
              <button type="button" className="switch-row" role="switch" aria-checked={account.serverSavesSent} onClick={() => edit({ serverSavesSent: !account.serverSavesSent })}>
                <span className="text">
                  The server keeps sent mail itself
                  <small>Gmail and Outlook do. Otherwise VoxBase puts a copy in Sent.</small>
                </span>
                <span className={`switch ${account.serverSavesSent ? 'on' : ''}`} />
              </button>
            </div>
          )}

          <button type="button" className="switch-row" role="switch" aria-checked={account.notify} onClick={() => edit({ notify: !account.notify })}>
            <span className="text">Tell me about new mail in this account</span>
            <span className={`switch ${account.notify ? 'on' : ''}`} />
          </button>
          <label className="field">
            <span className="label">Signature</span>
            <textarea className="input mail-signature" rows={3} placeholder="Added to the end of new messages" value={account.signature} onChange={(event) => edit({ signature: event.target.value })} />
          </label>
          {error && <div className="banner banner-error">{error}</div>}
        </div>
        <div className="dialog-foot">
          {busy && (
            <span className="hint mail-busy">
              <Icon name="spinner" size={14} className="mail-spin" />
              {busy}
            </span>
          )}
          <div className="spacer" />
          <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={close}>
            Cancel
          </button>
          {existing && microsoft && existing.auth === 'Microsoft' && (
            <button type="button" className="btn" disabled={!!busy || !microsoftAvailable} onClick={() => void submit(true)}>
              Sign in again
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={!!busy || (microsoft && !microsoftAvailable)}>
            {existing ? 'Save account' : microsoft ? 'Sign in with Microsoft' : 'Add account'}
          </button>
        </div>
      </form>
    </div>
  )
}
