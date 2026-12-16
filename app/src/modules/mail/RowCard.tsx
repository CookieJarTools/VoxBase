import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { call } from '../../lib/backend'
import { hueOf } from '../../lib/format'
import { Icon } from '../../shell/Icon'
import { initial, shortDate } from './format'
import { gap, ownWords, turn } from './replies'
import { senderOf, useMail } from './store'
import type { Conversation, Thread } from './types'

/** How long the pointer rests on a row before its card shows, and how long the card waits for it to come back. */
const SHOW_AFTER = 500
const HIDE_AFTER = 160
/** The card's width, and the room it keeps from the window's edges. */
const WIDTH = 360
const MARGIN = 8

interface Hovered {
  row: Conversation
  /** Where the row is on screen. */
  rect: { top: number; bottom: number; left: number; right: number }
}

const useHovered = create<{ hovered: Hovered | null }>(() => ({ hovered: null }))

let showTimer: ReturnType<typeof setTimeout> | undefined
let hideTimer: ReturnType<typeof setTimeout> | undefined

/** What a row and the card do with the pointer: rest on a row to show its card; leave both to hide it. */
export const rowHover = {
  enter(row: Conversation, element: HTMLElement) {
    clearTimeout(hideTimer)
    clearTimeout(showTimer)
    showTimer = setTimeout(() => {
      // Not while rows are being ticked or dragged over.
      if (useMail.getState().picked.length > 0 || !element.isConnected) return
      const box = element.getBoundingClientRect()
      useHovered.setState({ hovered: { row, rect: { top: box.top, bottom: box.bottom, left: box.left, right: box.right } } })
    }, SHOW_AFTER)
  },
  leave() {
    clearTimeout(showTimer)
    hideTimer = setTimeout(() => useHovered.setState({ hovered: null }), HIDE_AFTER)
  },
  /** Hides it at once, as when the list scrolls or a row is clicked. */
  close() {
    clearTimeout(showTimer)
    clearTimeout(hideTimer)
    if (useHovered.getState().hovered) useHovered.setState({ hovered: null })
  }
}

/** Conversations read for cards, by row and how recent it is, so a card shows at once the second time. */
const read = new Map<string, Thread>()
const keyOf = (row: Conversation) => `${row.id}:${row.date}:${row.count}`

/** The card beside a row: whose turn it is, the last three messages, and the files in the conversation. */
export function RowCard() {
  const hovered = useHovered((s) => s.hovered)
  const [thread, setThread] = useState<Thread | null>(null)

  useEffect(() => {
    if (!hovered) return
    const key = keyOf(hovered.row)
    const known = read.get(key)
    setThread(known ?? null)
    if (known) return
    let current = true
    call<Thread>('mail.thread', { id: hovered.row.id })
      .then((found) => {
        if (read.size > 200) read.clear()
        read.set(key, found)
        if (current) setThread(found)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [hovered])

  useEffect(() => {
    const close = () => rowHover.close()
    window.addEventListener('blur', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', close)
    }
  }, [])

  if (!hovered) return null
  const { row, rect } = hovered
  const messages = thread?.messages ?? []
  const last = messages.slice(-3)
  const earlier = messages.length - last.length
  const people = new Set(messages.map((message) => (message.fromMe ? 'me' : message.fromAddr.toLowerCase()))).size
  const files = thread ? Object.values(thread.files).flat() : []
  // Beside the row, over the reading pane, kept on screen.
  const left = Math.min(rect.right - 24, window.innerWidth - WIDTH - MARGIN)
  const top = Math.max(MARGIN, Math.min(rect.top, window.innerHeight - 340))

  return (
    <div
      className="mail-rowcard"
      role="dialog"
      aria-label={`${row.subject || '(no subject)'}, ${row.count} ${row.count === 1 ? 'message' : 'messages'}`}
      style={{ left, top, width: WIDTH }}
      onMouseEnter={() => clearTimeout(hideTimer)}
      onMouseLeave={() => rowHover.leave()}
      onClick={() => {
        rowHover.close()
        void useMail.getState().select(row.id)
      }}
    >
      <div className="mail-rowcard-head">
        <div className="mail-rowcard-subject">{row.subject || '(no subject)'}</div>
        <div className="mail-rowcard-meta">
          {row.count} {row.count === 1 ? 'message' : 'messages'}
          {people > 1 && ` · ${people} people`}
          {messages.length > 0 && ` · since ${shortDate(messages[0].date)}`}
        </div>
      </div>
      {!thread ? (
        <div className="mail-rowcard-wait">
          <Icon name="spinner" size={14} className="mail-spin" />
        </div>
      ) : (
        <>
          <div className={`mail-rowcard-turn ${messages.at(-1)?.fromMe ? 'yours' : messages.some((message) => message.fromMe) ? 'owed' : ''}`}>{turn(messages)}</div>
          <div className="mail-rowcard-list">
            {last.map((message, at) => {
              const sender = message.fromMe ? 'You' : senderOf(message)
              return (
                <div key={message.id} className="mail-rowcard-item">
                  {at > 0 && <div className="mail-rowcard-gap">{gap(last[at - 1], message)}</div>}
                  <div className="mail-rowcard-message">
                    <span className="avatar mail-rowcard-avatar" style={{ ['--h' as string]: hueOf(message.fromMe ? 'you' : message.fromAddr || sender) }}>
                      {initial(sender)}
                    </span>
                    <div className="mail-rowcard-text">
                      <div className="mail-rowcard-top">
                        <span className={`mail-rowcard-from ${message.fromMe ? 'mail-you' : ''}`}>{sender}</span>
                        {!message.seen && <span className="mail-rowcard-dot" aria-label="Unread" />}
                        <span className="mail-rowcard-date">{shortDate(message.date)}</span>
                      </div>
                      <div className="mail-rowcard-snippet">{ownWords(message.snippet) || message.snippet || 'No preview yet'}</div>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
          {(files.length > 0 || earlier > 0) && (
            <div className="mail-rowcard-foot">
              {files.length > 0 && (
                <span className="mail-rowcard-files" title={files.join('\n')}>
                  <Icon name="paperclip" size={12} />
                  {files.join(', ')}
                </span>
              )}
              {earlier > 0 && <span className="mail-rowcard-earlier">{earlier} earlier</span>}
            </div>
          )}
        </>
      )}
    </div>
  )
}
