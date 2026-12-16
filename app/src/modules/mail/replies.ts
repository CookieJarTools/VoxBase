// Words about replies: whose turn it is in a conversation, how long between messages, whether a message of
// yours is still waiting on an answer, and what a folded quote holds.

import { dayOf, firstName, shortDate } from './format'
import type { Conversation, Fold, ThreadMessage } from './types'

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** "Awaiting reply" shows from this many days after your message… */
export const AWAITING_FROM = 3
/** …to this many. Older than that, it's history rather than a reminder. */
export const AWAITING_TO = 14

/** A stretch of time in words: "40 min", "14 h", "6 days". */
export function span(seconds: number): string {
  const s = Math.max(0, seconds)
  if (s < HOUR) return `${Math.max(1, Math.round(s / MINUTE))} min`
  if (s < 2 * DAY) return `${Math.round(s / HOUR)} h`
  const days = Math.round(s / DAY)
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

/** How long ago, in words: "just now", "40 min ago", "yesterday", "6 days ago", or the date past a month. */
export function ago(seconds: number, now = Date.now() / 1000): string {
  const s = now - seconds
  if (s < MINUTE) return 'just now'
  if (s < 2 * DAY && s >= DAY) return 'yesterday'
  if (s > 30 * DAY) return `on ${shortDate(seconds)}`
  return `${span(s)} ago`
}

/** What you wrote, without the quoted history some apps put in the preview after it. */
export function ownWords(snippet: string): string {
  const cut = snippet.search(/(?:^|\s)(?:From:\s|-{3,}\s*Original|_{6,}|On\s.{0,120}?\swrote:)/i)
  return (cut < 0 ? snippet : snippet.slice(0, cut)).trim()
}

/** A last message that closes a conversation rather than asks something: "Thanks, that's all I needed." */
export function isThanks(snippet: string): boolean {
  const words = ownWords(snippet)
  if (!words || words.includes('?') || words.split(/\s+/).length > 15) return false
  return /\b(thanks|thank you|thx|cheers|much appreciated|perfect|brilliant|great|lovely|wonderful|sounds good|will do|no problem|noted|ok|okay)\b/i.test(words)
}

/** How many days a conversation has waited on an answer to you, when that's worth a chip in the list; else 0. */
export function awaitingDays(row: Conversation, now = Date.now() / 1000): number {
  if (!row.lastFromMe || row.count < 2) return 0
  const days = Math.floor((now - row.date) / DAY)
  if (days < AWAITING_FROM || days > AWAITING_TO) return 0
  return isThanks(row.snippet) ? 0 : days
}

const nameOf = (message: ThreadMessage) => firstName(message.fromName, message.fromAddr)

/** Whose turn it is, in one line: "Dana wrote 2 h ago. You haven't answered yet." */
export function turn(messages: ThreadMessage[], now = Date.now() / 1000): string {
  const last = messages.at(-1)
  if (!last) return ''
  const when = ago(last.date, now)
  if (last.fromMe) {
    if (messages.length === 1) return `You wrote ${when}.`
    const theirs = messages.some((message) => !message.fromMe)
    if (!theirs) return `You wrote ${when}. No answer yet.`
    if (now - last.date > AWAITING_TO * DAY) return `You replied ${when}. No answer since.`
    return `You replied ${when}. No answer yet.`
  }
  const yours = messages.some((message) => message.fromMe)
  if (yours) {
    const before = messages.at(-2)
    if (before?.fromMe) return `${nameOf(last)} answered you ${when}. You haven't answered yet.`
    return `${nameOf(last)} wrote ${when}. You haven't answered yet.`
  }
  return `${nameOf(last)} wrote ${when}.`
}

/** The time between two messages, said as an answer when it changes hands: "answered 14 h later". */
export function gap(before: ThreadMessage, after: ThreadMessage): string {
  const later = `${span(after.date - before.date)} later`
  return before.fromMe !== after.fromMe ? `answered ${later}` : later
}

/** What the "answering" link under a message's sender says: "answering your message of 9 Dec". */
export function answering(parent: ThreadMessage): string {
  const whose = parent.fromMe ? 'your' : `${nameOf(parent)}'s`
  return `answering ${whose} message of ${dayOf(parent.date)}`
}

/** What a folded history says: in this conversation, or who wrote what it quotes when that isn't here. */
export function historyLabel(fold: Fold, inConversation: boolean): { title: string; detail: string } {
  const count = Math.max(1, fold.quoted)
  if (inConversation) return { title: 'Quoted history', detail: `${count} earlier ${count === 1 ? 'message' : 'messages'}, all in this conversation` }
  const from = fold.quotedFrom
  if (!from) return { title: 'Quoted history', detail: `${count} earlier ${count === 1 ? 'message' : 'messages'}, not downloaded` }
  return { title: 'Quoted', detail: `${from.name}${from.date ? `, ${dayOf(from.date)}` : ''}, not downloaded` }
}
