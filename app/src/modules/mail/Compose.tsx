import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { call, inTauri } from '../../lib/backend'
import { bytes } from '../../lib/format'
import { Icon } from '../../shell/Icon'
import { fail, prompt } from '../../shell/store'
import { accountLabel, useMail } from './store'
import type { DraftAttachment } from './types'

const AUTOSAVE_MS = 3000

interface Contact {
  name: string
  addr: string
}

/** Where the address being typed starts: after the last comma or semicolon outside quotes. */
function lastStart(text: string): number {
  let quoted = false
  let start = 0
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '"') quoted = !quoted
    else if ((char === ',' || char === ';') && !quoted) start = index + 1
  }
  return start
}

function written(contact: Contact): string {
  if (!contact.name) return contact.addr
  return /[,;"<]/.test(contact.name) ? `"${contact.name.replace(/"/g, '')}" <${contact.addr}>` : `${contact.name} <${contact.addr}>`
}

/** A line of recipients, suggesting people from earlier mail as an address is typed. */
function Recipients({ label, value, onChange, autoFocus }: { label: string; value: string; onChange(value: string): void; autoFocus?: boolean }) {
  const [suggestions, setSuggestions] = useState<Contact[]>([])
  const [highlighted, setHighlighted] = useState(0)
  const asked = useRef(0)

  const suggest = (text: string) => {
    const query = text.slice(lastStart(text)).trim()
    const turn = ++asked.current
    if (query.length < 2 || query.includes('>')) return setSuggestions([])
    call<Contact[]>('mail.contacts', { query })
      .then((found) => {
        if (turn !== asked.current) return
        setSuggestions(found)
        setHighlighted(0)
      })
      .catch(() => setSuggestions([]))
  }
  const pick = (contact: Contact) => {
    const start = lastStart(value)
    onChange(`${value.slice(0, start)}${start > 0 ? ' ' : ''}${written(contact)}, `)
    asked.current++
    setSuggestions([])
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (suggestions.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setHighlighted((highlighted + step + suggestions.length) % suggestions.length)
    } else if ((event.key === 'Enter' && !event.ctrlKey && !event.metaKey) || event.key === 'Tab') {
      event.preventDefault()
      pick(suggestions[highlighted])
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      setSuggestions([])
    }
  }
  return (
    <label className="mail-compose-row">
      <span className="mail-compose-label">{label}</span>
      <input
        value={value}
        autoFocus={autoFocus}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          onChange(event.target.value)
          suggest(event.target.value)
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setTimeout(() => setSuggestions([]), 120)}
      />
      {suggestions.length > 0 && (
        <div className="menu mail-suggest" role="listbox">
          {suggestions.map((contact, index) => (
            <button
              key={contact.addr}
              role="option"
              aria-selected={index === highlighted}
              className={`mail-suggestion ${index === highlighted ? 'on' : ''}`}
              onMouseDown={(event) => {
                event.preventDefault()
                pick(contact)
              }}
              onMouseEnter={() => setHighlighted(index)}
            >
              <span>{contact.name || contact.addr}</span>
              {contact.name && <small>{contact.addr}</small>}
            </button>
          ))}
        </div>
      )}
    </label>
  )
}

export function Compose() {
  const composer = useMail((s) => s.composer)
  const accounts = useMail((s) => s.settings.accounts)
  const mono = useMail((s) => s.settings.monospaceBodies)
  const store = useMail.getState()
  const key = composer?.key
  const draft = composer?.draft
  const [copies, setCopies] = useState(false)
  const body = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const current = useMail.getState().composer
    if (!current) return
    setCopies(current.draft.cc !== '' || current.draft.bcc !== '')
    // A reply starts in the text, above the quote; a new message starts at the recipient.
    if (current.draft.to.trim() !== '' && body.current) {
      body.current.focus()
      body.current.setSelectionRange(0, 0)
      body.current.scrollTop = 0
    }
  }, [key])

  // Keeps what is being written in Drafts, a few seconds after the last change.
  useEffect(() => {
    if (!draft) return
    const timer = setTimeout(() => void useMail.getState().autosave(), AUTOSAVE_MS)
    return () => clearTimeout(timer)
  }, [draft])

  if (!composer || !draft) return null

  const attach = async () => {
    try {
      let paths: string[] = []
      if (inTauri) {
        const dialog = await import('@tauri-apps/plugin-dialog')
        const picked = await dialog.open({ multiple: true, title: 'Attach files' })
        paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked]
      } else {
        const typed = await prompt({ title: 'Attach a file', label: 'Path to the file', confirm: 'Attach file' })
        if (typed) paths = [typed]
      }
      if (paths.length === 0) return
      const added = await call<DraftAttachment[]>('mail.attach', { paths })
      const now = useMail.getState().composer?.draft.attachments ?? []
      store.editDraft({ attachments: [...now, ...added] })
    } catch (error) {
      fail(error)
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void store.send()
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      void store.closeComposer()
    }
  }

  return (
    <div className="overlay" onMouseDown={() => void store.closeComposer()}>
      <div className="dialog mail-compose" role="dialog" aria-label={composer.title} onMouseDown={(event) => event.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="dialog-head">
          <div className="dialog-title">{composer.title}</div>
          <button className="icon-btn" title="Close and keep as a draft (Esc)" onClick={() => void store.closeComposer()}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="mail-compose-fields">
          {accounts.length > 1 && (
            <label className="mail-compose-row">
              <span className="mail-compose-label">From</span>
              <select value={draft.account} onChange={(event) => store.editDraft({ account: event.target.value })}>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name ? `${account.name} <${account.email}>` : accountLabel(account)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="mail-compose-to">
            <Recipients key={`to-${key}`} label="To" value={draft.to} onChange={(to) => store.editDraft({ to })} autoFocus={draft.to.trim() === ''} />
            {!copies && (
              <button className="btn btn-ghost btn-sm" onClick={() => setCopies(true)}>
                Cc, Bcc
              </button>
            )}
          </div>
          {copies && <Recipients key={`cc-${key}`} label="Cc" value={draft.cc} onChange={(cc) => store.editDraft({ cc })} />}
          {copies && <Recipients key={`bcc-${key}`} label="Bcc" value={draft.bcc} onChange={(bcc) => store.editDraft({ bcc })} />}
          <label className="mail-compose-row">
            <span className="mail-compose-label">Subject</span>
            <input value={draft.subject} onChange={(event) => store.editDraft({ subject: event.target.value })} />
          </label>
        </div>
        <textarea
          ref={body}
          className={`mail-compose-body ${mono ? 'mono' : ''}`}
          aria-label="Message"
          value={draft.body}
          placeholder="Write your message"
          onChange={(event) => store.editDraft({ body: event.target.value })}
        />
        {draft.attachments.length > 0 && (
          <div className="mail-attachments">
            {draft.attachments.map((attachment, index) => (
              <div key={`${attachment.path}-${index}`} className="mail-attachment" title={attachment.path}>
                <span className="mail-attachment-name">
                  <Icon name="paperclip" size={14} />
                  <span>{attachment.name}</span>
                  <small>{bytes(attachment.size)}</small>
                </span>
                <button className="icon-btn" title={`Remove ${attachment.name}`} onClick={() => store.editDraft({ attachments: draft.attachments.filter((_, at) => at !== index) })}>
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {composer.error && <div className="banner banner-error mail-compose-error">{composer.error}</div>}
        <div className="dialog-foot">
          <button className="btn btn-ghost" onClick={() => void attach()}>
            <Icon name="paperclip" size={14} />
            Attach files
          </button>
          <div className="spacer" />
          <button className="btn btn-ghost" onClick={() => void store.discardComposer()}>
            Discard
          </button>
          <button className="btn btn-primary" disabled={composer.busy} title="Ctrl+Enter" onClick={() => void store.send()}>
            <Icon name="send" size={14} />
            Send
          </button>
        </div>
      </div>
    </div>
  )
}
