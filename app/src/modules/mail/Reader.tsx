import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { call, inTauri, listen } from '../../lib/backend'
import { bytes, hueOf } from '../../lib/format'
import { Icon } from '../../shell/Icon'
import { fail, menuAt, toast, useShell, type MenuEntry } from '../../shell/store'
import { initial, longDate, people, shortDate } from './format'
import { messageMenu } from './List'
import { openLink, senderOf, useMail, type Images, type Mode } from './store'
import type { Attachment, Line, Opened, Preview, Sending, Span, ThreadMessage } from './types'
import { Linked, RefText } from '../../shell/Linked'
import { actionsFor, useLinkPicker } from '../../shell/links'

/**
 * The frame may run nothing and reach nothing: no scripts, no forms, no popups, no moving the app. It
 * shares the app's origin only so the app can reach in and take its link clicks; without `allow-scripts`
 * nothing in the message can make use of that.
 */
const SANDBOX = 'allow-same-origin'

/**
 * Takes the clicks on the frame's links and opens them the way links open everywhere else. The back end
 * left the links with no `href`, only `data-href`, so the message itself never goes anywhere inside the frame.
 */
function catchLinks(frame: HTMLIFrameElement) {
  const page = frame.contentDocument
  if (!page) return
  const follow = (event: MouseEvent) => {
    // Elements from the frame's document aren't instances of this window's Element, so no instanceof here.
    const link = (event.target as Element | null)?.closest?.('a[data-href], a[href], area[href]')
    if (!link) return
    event.preventDefault()
    if (event.type === 'auxclick' && event.button !== 1) return
    const url = link.getAttribute('data-href') ?? link.getAttribute('href')
    if (url) openLink(url)
  }
  page.addEventListener('click', follow)
  page.addEventListener('auxclick', follow)
}

/** The page for the frame, with each image that has been fetched put where its placeholder was. */
function pageWith(page: string, images: Images): string {
  if (images.state !== 'shown') return page
  return page.replace(/src="vbimg:(\d+)"/g, (whole, index: string) => {
    const url = images.urls[Number(index)]
    return url ? `src="${url}"` : whole
  })
}

export function Reader() {
  const selected = useMail((s) => s.selected)
  const opened = useMail((s) => s.opened)
  const store = useMail.getState()

  if (selected === null) {
    return (
      <div className="pane mail-reader">
        <div className="empty mail-reader-empty">
          <Icon name="mail" size={28} className="empty-art" />
          <h2>No message selected</h2>
          <p>
            Pick one from the list, or press <kbd>C</kbd> to write something new.
          </p>
          <div className="empty-actions">
            <button className="btn" onClick={() => void store.compose()}>
              Write a message
            </button>
          </div>
        </div>
      </div>
    )
  }
  if (!opened) return <div className="pane mail-reader" aria-busy />
  return <Message opened={opened} />
}

function Message({ opened }: { opened: Opened }) {
  const mode = useMail((s) => s.mode)
  const images = useMail((s) => s.images)
  const mono = useMail((s) => s.settings.monospaceBodies)
  const thread = useMail((s) => s.thread)
  const row = useMail((s) => s.messages.find((entry) => entry.id === s.selected))
  const selected = useMail((s) => s.selected)
  const store = useMail.getState()
  const detail = opened.detail
  const id = detail.id
  const members = thread?.messages ?? []
  const focused = members.find((message) => message.id === id)
  const mine = focused?.fromMe ?? false
  const sender = mine ? 'You' : senderOf(detail)
  const original = opened.original
  const shown: Mode = mode === 'original' && !original ? 'simplified' : mode === 'plain' && !opened.plain ? 'simplified' : mode
  const page = useMemo(() => (original ? pageWith(original.page, images) : ''), [original, images])
  // Answering your own message answers the last person who wrote to you in the conversation.
  const replyTo = mine ? ([...members].reverse().find((message) => !message.fromMe)?.id ?? id) : id
  // The conversation as a whole is archived or deleted from here, not just the message in view.
  const whole = selected ?? id
  const scroller = useRef<HTMLDivElement>(null)
  const open = useRef<HTMLElement>(null)

  // Brings the message in view to the top when it isn't the first, so a long conversation opens on what's new.
  useEffect(() => {
    const box = scroller.current
    const article = open.current
    if (!box || !article) return
    box.scrollTop = members.length > 1 && members[0]?.id !== id ? Math.max(0, article.offsetTop - 8) : 0
  }, [id, members.length > 1])

  const more = (event: ReactMouseEvent) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const menu: MenuEntry[] = messageMenu(row ?? detail, { x: rect.right, y: rect.bottom + 4 })
    if (original) {
      menu.push('divider', { label: 'Open in browser', icon: 'external', run: () => void call('mail.openInBrowser', { id }).catch(fail) })
      if (original.links.length > 0) {
        menu.push({
          label: 'Links in this message…',
          icon: 'link',
          // Every link with its real target, so one that says one thing and points at another shows.
          run: () =>
            setTimeout(() =>
              useShell.getState().openMenu(
                rect.right,
                rect.bottom + 4,
                original.links.slice(0, 40).map((link) => ({ label: linkLabel(link.text, link.url), icon: 'external' as const, run: () => openLink(link.url) }))
              )
            )
        })
      }
    }
    // What the other modules can do with an email: make an issue of it, write a note about it.
    menu.push('divider', ...actionsFor(`mail:${id}`), { label: 'Link to…', icon: 'link', run: () => useLinkPicker.getState().open(`mail:${id}`) })
    menuAt(event, menu)
  }

  const at = members.findIndex((message) => message.id === id)
  const before = at < 0 ? [] : members.slice(0, at)
  const after = at < 0 ? [] : members.slice(at + 1)

  return (
    <div className="pane mail-reader">
      <div className="bar">
        <button className="btn btn-ghost btn-sm" title="Reply (R)" onClick={() => void store.reply(replyTo, false)}>
          <Icon name="reply" size={14} />
          Reply
        </button>
        <button className="btn btn-ghost btn-sm" title="Reply all (A)" onClick={() => void store.reply(replyTo, true)}>
          Reply all
        </button>
        <button className="btn btn-ghost btn-sm" title="Forward (F)" onClick={() => void store.forward(id)}>
          <Icon name="arrowRight" size={14} />
          Forward
        </button>
        <div className="bar-spacer" />
        {(original || opened.plain) && (
          <div className="segmented" role="tablist" aria-label="How the message is shown">
            <button className={shown === 'simplified' ? 'on' : ''} title="Text only: no images, nothing loaded" onClick={() => store.setMode('simplified')}>
              Simplified
            </button>
            {original && (
              <button className={shown === 'original' ? 'on' : ''} title="The sender's own layout" onClick={() => store.setMode('original')}>
                Original
              </button>
            )}
            {opened.plain && (
              <button className={shown === 'plain' ? 'on' : ''} title="The plain-text version the sender included" onClick={() => store.setMode('plain')}>
                Plain
              </button>
            )}
          </div>
        )}
        <button className="icon-btn" title={detail.seen ? 'Mark as unread (U)' : 'Mark as read (U)'} onClick={() => store.seen([id], !detail.seen)}>
          <Icon name={detail.seen ? 'mail' : 'check'} size={16} />
        </button>
        <button className="icon-btn" title={detail.flagged ? 'Remove flag (S)' : 'Flag (S)'} onClick={() => store.flag(id, !detail.flagged)}>
          <Icon name="flag" size={16} filled={detail.flagged} className={detail.flagged ? 'mail-flagged' : ''} />
        </button>
        <button className="icon-btn" title="Archive (E)" onClick={() => store.archive(whole)}>
          <Icon name="archive" size={16} />
        </button>
        <button className="icon-btn" title="Delete (Delete)" onClick={() => store.remove(whole)}>
          <Icon name="trash" size={16} />
        </button>
        <button className="icon-btn" title="More" onClick={more}>
          <Icon name="more" size={16} />
        </button>
      </div>

      <div className="scroll mail-thread" ref={scroller}>
        <header className="mail-head">
          <h1 className="mail-subject">{detail.subject ? <RefText text={detail.subject} /> : '(no subject)'}</h1>
          {members.length > 1 && <ThreadMeta members={members} />}
        </header>

        <Cards key={whole} members={before} fold />

        <article className={`mail-open ${mine ? 'mine' : ''} ${members.length > 1 ? 'in-thread' : ''}`} ref={open}>
          <div className="mail-from">
            <span className="avatar" style={{ ['--h' as string]: hueOf(mine ? 'you' : detail.fromAddr || sender) }}>
              {initial(sender)}
            </span>
            <div className="mail-from-text">
              <div className="mail-from-name">
                <span className={mine ? 'mail-you' : ''}>{sender}</span>
                {(detail.fromName || mine) && <span className="mail-from-addr">{detail.fromAddr}</span>}
                {focused?.role === 'sent' && <span className="chip chip-faint mail-folder-chip">Sent</span>}
              </div>
              <div className="mail-to" title={[...detail.to, ...detail.cc].map(([name, address]) => (name ? `${name} <${address}>` : address)).join('\n')}>
                To {people(detail.to) || 'undisclosed recipients'}
                {detail.cc.length > 0 && `, cc ${people(detail.cc)}`}
              </div>
            </div>
            <div className="mail-head-side">
              <span className="mail-date">{longDate(detail.date)}</span>
              {opened.unsubscribe && (
                <button className="btn btn-ghost btn-sm" title={opened.unsubscribe} onClick={() => openLink(opened.unsubscribe!)}>
                  Unsubscribe
                </button>
              )}
            </div>
          </div>
          <MailLinks id={id} />

          {shown === 'original' && original && original.remoteImages > 0 && images.state !== 'shown' && (
            <div className="mail-images">
              <Icon name="eye" size={14} />
              {images.state === 'loading' ? (
                <span>
                  Loading images, {images.done} of {original.remoteImages}…
                </span>
              ) : (
                <>
                  <span>Images from the web are hidden, so the sender can't tell you opened this.</span>
                  <button className="btn btn-sm" onClick={() => void store.showImages(false)}>
                    Show images
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => void store.showImages(true)}>
                    Always for {sender}
                  </button>
                </>
              )}
            </div>
          )}
          {shown === 'original' && images.state === 'shown' && (opened.trusted || images.failed > 0) && (
            <div className="mail-images">
              <Icon name="eye" size={14} />
              <span>{images.failed > 0 ? `${images.failed} of the images couldn't be loaded.` : `Images from ${sender} are always shown.`}</span>
              {opened.trusted && (
                <button className="btn btn-ghost btn-sm" onClick={() => store.hideImages()}>
                  Stop showing them
                </button>
              )}
            </div>
          )}

          {!opened.loaded ? (
            <div className="mail-wait">
              <Icon name="spinner" size={16} className="mail-spin" />
              Downloading this message…
            </div>
          ) : shown === 'original' && original ? (
            <Frame page={page} />
          ) : (
            <div className="mail-body">
              <Text lines={(shown === 'plain' ? opened.plain : opened.simplified) ?? []} mono={mono || shown === 'plain'} />
            </div>
          )}

          {opened.attachments && opened.attachments.length > 0 && <Attachments id={id} attachments={opened.attachments} />}
        </article>

        <Cards members={after} />
        {thread?.sending.map((outgoing) => <SendingCard key={outgoing.id} outgoing={outgoing} />)}
      </div>
      <PreviewOverlay />
    </div>
  )
}

/** "4 messages · Ann, You, Tom" under the subject of a conversation. */
function ThreadMeta({ members }: { members: ThreadMessage[] }) {
  const names: { name: string; me: boolean }[] = []
  for (const message of members) {
    const name = message.fromMe ? 'You' : senderOf(message)
    if (!names.some((entry) => entry.name === name)) names.push({ name, me: message.fromMe })
  }
  return (
    <div className="mail-thread-meta">
      {members.length} messages ·{' '}
      {names.map((entry, at) => (
        <span key={entry.name}>
          {at > 0 && ', '}
          <span className={entry.me ? 'mail-you' : ''}>{entry.name}</span>
        </span>
      ))}
    </div>
  )
}

/** The other messages of the conversation, one line each; with `fold`, a long run keeps the first and the last two and folds the rest. */
function Cards({ members, fold = false }: { members: ThreadMessage[]; fold?: boolean }) {
  const [unfolded, setUnfolded] = useState(false)
  if (members.length === 0) return null
  if (!fold || unfolded || members.length <= 4) return <>{members.map((message) => <Card key={message.id} message={message} />)}</>
  const hidden = members.length - 3
  return (
    <>
      <Card message={members[0]} />
      <button className="mail-fold" onClick={() => setUnfolded(true)}>
        {hidden} more {hidden === 1 ? 'message' : 'messages'}
      </button>
      {members.slice(-2).map((message) => (
        <Card key={message.id} message={message} />
      ))}
    </>
  )
}

/** One message of the conversation folded to its first line; clicking it opens it in full. Yours are tinted. */
function Card({ message }: { message: ThreadMessage }) {
  const sender = message.fromMe ? 'You' : senderOf(message)
  return (
    <button className={`mail-card ${message.fromMe ? 'mine' : ''} ${message.seen ? '' : 'unread'}`} title="Open this message" onClick={() => void useMail.getState().focus(message.id)}>
      <span className="avatar mail-card-avatar" style={{ ['--h' as string]: hueOf(message.fromMe ? 'you' : message.fromAddr || sender) }}>
        {initial(sender)}
      </span>
      <span className="mail-card-main">
        <span className="mail-card-top">
          <span className={`mail-card-from ${message.fromMe ? 'mail-you' : ''}`}>{sender}</span>
          {message.fromMe && message.to.length > 0 && <span className="mail-card-to">to {people(message.to)}</span>}
          {message.role === 'sent' && <span className="chip chip-faint mail-folder-chip">Sent</span>}
          {message.attachments && <Icon name="paperclip" size={12} />}
          <span className="mail-card-date">{shortDate(message.date)}</span>
        </span>
        <span className="mail-card-snippet">{message.snippet || 'No preview yet'}</span>
      </span>
    </button>
  )
}

/** Your reply while it waits in the outbox, at the end of its conversation until the server's copy arrives. */
function SendingCard({ outgoing }: { outgoing: Sending }) {
  const label = outgoing.state === 'failed' ? "Couldn't send" : outgoing.state === 'sending' ? 'Sending' : 'Waiting to send'
  return (
    <div className="mail-card mine mail-card-static">
      <span className="avatar mail-card-avatar" style={{ ['--h' as string]: hueOf('you') }}>
        Y
      </span>
      <span className="mail-card-main">
        <span className="mail-card-top">
          <span className="mail-card-from mail-you">You</span>
          <span className="mail-card-to">to {outgoing.recipients.join(', ')}</span>
          <span className={`chip ${outgoing.state === 'failed' ? 'chip-danger' : 'chip-faint'} mail-folder-chip`}>{label}</span>
        </span>
        <span className="mail-card-snippet">{outgoing.snippet}</span>
      </span>
    </div>
  )
}

/** The sender's page, as tall as its content so the conversation scrolls as one. */
function Frame({ page }: { page: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const fit = () => {
    const element = frame.current
    const body = element?.contentDocument?.documentElement
    if (element && body) element.style.height = `${Math.max(120, body.scrollHeight)}px`
  }
  // A narrower pane makes the page taller.
  useEffect(() => {
    const element = frame.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let width = element.clientWidth
    const watch = new ResizeObserver(() => {
      if (element.clientWidth === width) return
      width = element.clientWidth
      fit()
    })
    watch.observe(element)
    return () => watch.disconnect()
  }, [])
  return (
    <iframe
      ref={frame}
      className="mail-frame"
      title="The message as its sender laid it out"
      sandbox={SANDBOX}
      referrerPolicy="no-referrer"
      srcDoc={page}
      onLoad={(event) => {
        const element = event.currentTarget
        catchLinks(element)
        fit()
        // Pictures that arrive later make it taller.
        element.contentDocument?.querySelectorAll('img').forEach((image) => image.addEventListener('load', fit))
      }}
    />
  )
}

/** A link's text beside where it really goes, so a link that says one thing and points at another shows. */
function linkLabel(text: string, url: string): string {
  let host = url
  try {
    host = url.startsWith('mailto:') ? url.slice(7).split('?')[0] : new URL(url).host
  } catch {
    // Shown as written.
  }
  const short = text.length > 40 ? `${text.slice(0, 40)}…` : text
  return short && short !== url ? `${short} → ${host}` : host
}

function Text({ lines, mono }: { lines: Line[]; mono: boolean }) {
  if (lines.every((line) => line.spans.length === 0)) return <p className="mail-blank">This message has no text.</p>
  return (
    <div className={`mail-text ${mono ? 'mono' : ''}`}>
      {lines.map((line, index) =>
        line.spans.length === 0 ? (
          <div key={index} className="mail-gap" />
        ) : (
          <div key={index} className={`mail-line ${line.heading ? 'heading' : ''} ${line.quote ? 'quote' : ''}`}>
            {line.spans.map((span, at) => (
              <Piece key={at} span={span} />
            ))}
          </div>
        )
      )}
    </div>
  )
}

function Piece({ span }: { span: Span }) {
  const style = `${span.bold ? 'b ' : ''}${span.italic ? 'i ' : ''}${span.code ? 'c ' : ''}${span.strike ? 's' : ''}`.trim() || undefined
  if (!span.link) return style ? <span className={style}>{span.text}</span> : <>{span.text}</>
  const link = span.link
  return (
    <a
      className={style}
      href={link}
      title={link}
      onClick={(event) => {
        event.preventDefault()
        openLink(link)
      }}
    >
      {span.text}
    </a>
  )
}

function Attachments({ id, attachments }: { id: number; attachments: Attachment[] }) {
  const store = useMail.getState()
  const save = async (attachment: Attachment) => {
    try {
      let path: string | null | undefined
      if (inTauri) {
        const dialog = await import('@tauri-apps/plugin-dialog')
        path = await dialog.save({ defaultPath: attachment.name, title: 'Save attachment' })
        if (!path) return
      }
      const saved = await call<{ path: string }>('mail.saveAttachment', { id, index: attachment.index, path })
      toast('ok', `Saved ${saved.path}`)
    } catch (error) {
      fail(error)
    }
  }
  const open = (attachment: Attachment) => void call('mail.openAttachment', { id, index: attachment.index }).catch(fail)
  const look = async (attachment: Attachment) => {
    try {
      const preview = await call<Preview>('mail.previewAttachment', { id, index: attachment.index })
      if (preview.kind === 'none') open(attachment)
      else store.setPreview(preview)
    } catch (error) {
      fail(error)
    }
  }
  return (
    <div className="mail-attachments">
      {attachments.map((attachment) => (
        <div key={attachment.index} className="mail-attachment">
          <button className="mail-attachment-name" title={`Look at ${attachment.name}`} onClick={() => void look(attachment)}>
            <Icon name="paperclip" size={14} />
            <span>{attachment.name}</span>
            <small>{bytes(attachment.size)}</small>
          </button>
          <button className="icon-btn" title="Save" onClick={() => void save(attachment)}>
            <Icon name="download" size={14} />
          </button>
          <button className="icon-btn" title="Open in its own program" onClick={() => open(attachment)}>
            <Icon name="external" size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}

function PreviewOverlay() {
  const preview = useMail((s) => s.preview)
  if (!preview || preview.kind === 'none') return null
  const close = () => useMail.getState().setPreview(null)
  return (
    <div className="overlay" onMouseDown={close}>
      <div className="dialog mail-preview" role="dialog" aria-label={preview.name} onMouseDown={(event) => event.stopPropagation()}>
        <div className="dialog-head">
          <div className="dialog-title">{preview.name}</div>
          <button className="icon-btn" title="Close" onClick={close}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="dialog-body">
          {preview.kind === 'image' && <img src={preview.url} alt={preview.name} />}
          {preview.kind === 'pages' && (
            <>
              {preview.urls.map((url, index) => (
                <img key={index} className="mail-page" src={url} alt={`Page ${index + 1}`} />
              ))}
              {preview.total > preview.urls.length && (
                <p className="hint">
                  The first {preview.urls.length} of {preview.total} pages. Open it in its own program for the rest.
                </p>
              )}
            </>
          )}
          {preview.kind === 'table' && (
            <>
              <table className="mail-table">
                <tbody>
                  {preview.rows.map((row, at) => (
                    <tr key={at}>
                      {row.map((cell, column) => (at === 0 ? <th key={column}>{cell}</th> : <td key={column}>{cell}</td>))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.more && <p className="hint">Only the first rows are shown.</p>}
            </>
          )}
          {preview.kind === 'text' && (
            <pre>
              {preview.text}
              {preview.more && '\n…'}
            </pre>
          )}
        </div>
      </div>
    </div>
  )
}

/** What this email is linked to, shown only once it is linked to something. */
function MailLinks({ id }: { id: number }) {
  const [any, setAny] = useState(false)
  useEffect(() => {
    let current = true
    const check = () =>
      void call<string[]>('links.of', { of: `mail:${id}` })
        .then((found) => current && setAny(found.length > 0))
        .catch(() => {})
    setAny(false)
    check()
    const stop = listen<string[]>('links-changed', (changed) => changed.includes(`mail:${id}`) && check())
    return () => {
      current = false
      stop()
    }
  }, [id])
  return any ? (
    <div className="mail-links">
      <Linked of={`mail:${id}`} />
    </div>
  ) : null
}
