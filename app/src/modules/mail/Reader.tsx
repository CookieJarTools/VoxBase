import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { call, inTauri, listen } from '../../lib/backend'
import { bytes, hueOf } from '../../lib/format'
import { Icon } from '../../shell/Icon'
import { fail, menuAt, toast, useShell, type MenuEntry } from '../../shell/store'
import { initial, longDate, people, shortDate } from './format'
import { messageMenu } from './List'
import { openLink, senderOf, useMail, type Images, type Mode } from './store'
import type { Attachment, Fold, Line, Opened, Preview, Sending, Span, ThreadMessage } from './types'
import { answering, historyLabel, ownWords } from './replies'
import { foldHistory } from './pageFold'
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
  const thread = useMail((s) => s.thread)
  const expanded = useMail((s) => s.expanded)
  const bodies = useMail((s) => s.bodies)
  const row = useMail((s) => s.messages.find((entry) => entry.id === s.selected))
  const selected = useMail((s) => s.selected)
  const store = useMail.getState()
  const detail = opened.detail
  const id = detail.id
  const members = thread?.messages ?? []
  const focused = members.find((message) => message.id === id)
  const mine = focused?.fromMe ?? false
  const original = opened.original
  const shown: Mode = mode === 'original' && !original ? 'simplified' : mode === 'plain' && !opened.plain ? 'simplified' : mode
  // Answering your own message answers the last person who wrote to you in the conversation.
  const replyTo = mine ? ([...members].reverse().find((message) => !message.fromMe)?.id ?? id) : id
  // The conversation as a whole is archived or deleted from here, not just the message in view.
  const whole = selected ?? id
  const scroller = useRef<HTMLDivElement>(null)
  const at = members.findIndex((message) => message.id === id)
  const folded = members.some((message) => !expanded.includes(message.id))

  // Brings the message in focus into view, at the top when it isn't the first, so a long conversation
  // opens on what's new and N and P land on the message they move to.
  useEffect(() => {
    const box = scroller.current
    const article = box?.querySelector<HTMLElement>(`[data-message="${id}"]`)
    if (!box || !article) return
    if (members.length <= 1 || members[0]?.id === id) box.scrollTop = 0
    else box.scrollTop = Math.max(0, article.offsetTop - 8)
  }, [id, members.length])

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
        {members.length > 1 && (
          <div className="mail-stepper" role="group" aria-label="Messages in this conversation">
            <button className="icon-btn" title="Previous message (P)" aria-label="Previous message" disabled={at <= 0} onClick={() => store.stepMessage(-1)}>
              <Icon name="chevronLeft" size={14} />
            </button>
            <span className="mail-stepper-count">
              {at + 1} of {members.length}
            </span>
            <button className="icon-btn" title="Next message (N)" aria-label="Next message" disabled={at >= members.length - 1} onClick={() => store.stepMessage(1)}>
              <Icon name="chevron" size={14} />
            </button>
          </div>
        )}
        {folded && (
          <button className="btn btn-ghost btn-sm" title="Show every message in full" onClick={() => store.expandAll()}>
            Expand all
          </button>
        )}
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

        {members.length === 0 ? (
          <Expanded member={null} body={opened} focused members={members} />
        ) : (
          <Members key={whole} members={members} expanded={expanded} bodies={bodies} focus={id} />
        )}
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

/** The conversation's messages in order: those open in full, and the rest one line each. A run of more
 *  than four folded ones keeps its first and last two, and folds the others behind "N more messages". */
function Members({ members, expanded, bodies, focus }: { members: ThreadMessage[]; expanded: number[]; bodies: Record<number, Opened>; focus: number }) {
  const [unfolded, setUnfolded] = useState<number[]>([])
  const out: ReactNode[] = []
  let at = 0
  while (at < members.length) {
    const message = members[at]
    if (expanded.includes(message.id)) {
      out.push(<Expanded key={message.id} member={message} body={bodies[message.id]} focused={message.id === focus} members={members} />)
      at++
      continue
    }
    let end = at
    while (end < members.length && !expanded.includes(members[end].id)) end++
    const run = members.slice(at, end)
    const first = run[0].id
    if (run.length > 4 && !unfolded.includes(first)) {
      const hidden = run.length - 3
      out.push(<Card key={first} message={run[0]} />)
      out.push(
        <button key={`fold-${first}`} className="mail-fold" onClick={() => setUnfolded((list) => [...list, first])}>
          {hidden} more {hidden === 1 ? 'message' : 'messages'}
        </button>
      )
      for (const entry of run.slice(-2)) out.push(<Card key={entry.id} message={entry} />)
    } else {
      for (const entry of run) out.push(<Card key={entry.id} message={entry} />)
    }
    at = end
  }
  return <>{out}</>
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
        <span className="mail-card-snippet">{ownWords(message.snippet) || message.snippet || 'No preview yet'}</span>
      </span>
    </button>
  )
}

/** One message in full: who wrote it and to whom, what it answers, and its words with the quoted history
 *  and the signature folded away. The one in focus is what the toolbar acts on, and shows its images. */
function Expanded({ member, body, focused, members }: { member: ThreadMessage | null; body: Opened | undefined; focused: boolean; members: ThreadMessage[] }) {
  const mode = useMail((s) => s.mode)
  const images = useMail((s) => s.images)
  const mono = useMail((s) => s.settings.monospaceBodies)
  const store = useMail.getState()
  const summary = body?.detail ?? member
  if (!summary) return null
  const id = summary.id
  const mine = member?.fromMe ?? false
  const sender = mine ? 'You' : senderOf(summary)
  const parent = member?.replyingTo ? members.find((message) => message.id === member.replyingTo) : undefined
  const original = body?.original
  const shown: Mode = mode === 'original' && !original ? 'simplified' : mode === 'plain' && !body?.plain ? 'simplified' : mode
  const history = body?.fold?.history !== undefined ? historyLabel(body.fold, parent !== undefined) : null
  const own = focused ? images : NO_IMAGES_SHOWN

  return (
    <article className={`mail-open ${mine ? 'mine' : ''} ${members.length > 1 ? 'in-thread' : ''} ${focused && members.length > 1 ? 'focused' : ''}`} data-message={id}>
      <div
        className="mail-from mail-from-head"
        title={focused ? (members.length > 1 ? 'Fold this message' : undefined) : 'Put this message in focus'}
        onClick={(event) => {
          if ((event.target as Element).closest('a, button')) return
          if (!focused) void store.focus(id)
          else if (members.length > 1) store.collapse(id)
        }}
      >
        <span className="avatar" style={{ ['--h' as string]: hueOf(mine ? 'you' : summary.fromAddr || sender) }}>
          {initial(sender)}
        </span>
        <div className="mail-from-text">
          <div className="mail-from-name">
            <span className={mine ? 'mail-you' : ''}>{sender}</span>
            {(summary.fromName || mine) && <span className="mail-from-addr">{summary.fromAddr}</span>}
            {member?.role === 'sent' && <span className="chip chip-faint mail-folder-chip">Sent</span>}
          </div>
          <div className="mail-to" title={[...summary.to, ...(body?.detail.cc ?? [])].map(([name, address]) => (name ? `${name} <${address}>` : address)).join('\n')}>
            To {people(summary.to) || 'undisclosed recipients'}
            {body && body.detail.cc.length > 0 && `, cc ${people(body.detail.cc)}`}
          </div>
          {parent && (
            <button className="mail-answering" title="Go to that message" onClick={() => void store.focus(parent.id)}>
              <Icon name="reply" size={11} />
              {answering(parent)}
            </button>
          )}
        </div>
        <div className="mail-head-side">
          <span className="mail-date">{longDate(summary.date)}</span>
          {focused && body?.unsubscribe && (
            <button className="btn btn-ghost btn-sm" title={body.unsubscribe} onClick={() => openLink(body.unsubscribe!)}>
              Unsubscribe
            </button>
          )}
        </div>
      </div>
      {focused && <MailLinks id={id} />}

      {focused && shown === 'original' && original && original.remoteImages > 0 && images.state !== 'shown' && (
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
      {focused && shown === 'original' && images.state === 'shown' && (body?.trusted || images.failed > 0) && (
        <div className="mail-images">
          <Icon name="eye" size={14} />
          <span>{images.failed > 0 ? `${images.failed} of the images couldn't be loaded.` : `Images from ${sender} are always shown.`}</span>
          {body?.trusted && (
            <button className="btn btn-ghost btn-sm" onClick={() => store.hideImages()}>
              Stop showing them
            </button>
          )}
        </div>
      )}

      {!body || !body.loaded ? (
        <div className="mail-wait">
          <Icon name="spinner" size={16} className="mail-spin" />
          {body ? 'Downloading this message…' : 'Opening…'}
        </div>
      ) : shown === 'original' && original ? (
        <Frame page={pageWith(original.page, own)} history={history} />
      ) : shown === 'plain' ? (
        <div className="mail-body">
          <Text lines={body.plain ?? []} mono />
        </div>
      ) : (
        <div className="mail-body">
          <FoldedText lines={body.simplified ?? []} fold={body.fold} history={history} mono={mono} />
        </div>
      )}

      {body?.attachments && body.attachments.length > 0 && <Attachments id={id} attachments={body.attachments} />}
    </article>
  )
}

const NO_IMAGES_SHOWN: Images = { state: 'blocked', done: 0, failed: 0, urls: {} }

/** A message's words with what repeats folded: the signature, then the quoted history, each opening in place. */
function FoldedText({ lines, fold, history, mono }: { lines: Line[]; fold: Fold | undefined; history: { title: string; detail: string } | null; mono: boolean }) {
  const [open, setOpen] = useState({ signature: false, history: false })
  const historyAt = fold?.history ?? lines.length
  const signatureAt = fold?.signature !== undefined && fold.signature < historyAt ? fold.signature : historyAt
  const signature = lines.slice(signatureAt, historyAt)
  const signatureText = signature
    .map((line) => line.spans.map((span) => span.text).join(''))
    .filter((text) => text.trim() && text.trim() !== '--')
    .slice(0, 3)
    .join(' · ')
  const own = lines.slice(0, signatureAt)
  return (
    <>
      {own.some((line) => line.spans.length > 0) || signatureAt === historyAt ? <Text lines={own} mono={mono} /> : null}
      {signature.length > 0 && (
        <div className="mail-folds">
          <button className="mail-fold-row" aria-expanded={open.signature} onClick={() => setOpen((now) => ({ ...now, signature: !now.signature }))}>
            <Icon name={open.signature ? 'chevronDown' : 'chevron'} size={12} />
            Signature
            {!open.signature && <span className="mail-fold-detail">{signatureText}</span>}
          </button>
          {open.signature && <Text lines={signature} mono={mono} />}
        </div>
      )}
      {history && historyAt < lines.length && (
        <div className="mail-folds">
          <button className="mail-fold-row" aria-expanded={open.history} onClick={() => setOpen((now) => ({ ...now, history: !now.history }))}>
            <Icon name={open.history ? 'chevronDown' : 'chevron'} size={12} />
            {history.title}
            <span className="mail-fold-detail">{history.detail}</span>
          </button>
          {open.history && <Text lines={lines.slice(historyAt)} mono={mono} />}
        </div>
      )}
    </>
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
function Frame({ page, history }: { page: string; history: { title: string; detail: string } | null }) {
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
        const document = element.contentDocument
        if (document && history) foldHistory(document, history, fit)
        fit()
        // Pictures that arrive later make it taller.
        document?.querySelectorAll('img').forEach((image) => image.addEventListener('load', fit))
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
