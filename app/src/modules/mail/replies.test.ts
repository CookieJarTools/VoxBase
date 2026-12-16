import { describe, expect, it } from 'vitest'
import { dayOf } from './format'
import { ago, answering, awaitingDays, gap, historyLabel, isThanks, ownWords, span, turn } from './replies'
import type { Conversation, ThreadMessage } from './types'

const NOW = Date.UTC(2026, 11, 16, 12) / 1000
const HOUR = 3600
const DAY = 24 * HOUR

function message(fromMe: boolean, date: number, name = 'Sam Porter'): ThreadMessage {
  return {
    id: date,
    account: 'a',
    folder: 1,
    subject: 'Kitchen',
    fromName: fromMe ? 'Me' : name,
    fromAddr: fromMe ? 'me@example.com' : 'sam@porter.example',
    to: [],
    date,
    snippet: '',
    seen: true,
    flagged: false,
    answered: false,
    attachments: false,
    category: 'Primary',
    fromMe,
    role: fromMe ? 'sent' : 'inbox',
    replyingTo: null
  } as unknown as ThreadMessage
}

function row(days: number, snippet: string, lastFromMe = true, count = 3): Conversation {
  return { ...message(lastFromMe, NOW - days * DAY), snippet, lastFromMe, count, ids: [1], people: [], replied: true, yourReply: null, thread: 1, latestFrom: ['', ''] } as unknown as Conversation
}

describe('time in words', () => {
  it('says spans and how long ago', () => {
    expect(span(40 * 60)).toBe('40 min')
    expect(span(14 * HOUR)).toBe('14 h')
    expect(span(6 * DAY)).toBe('6 days')
    expect(ago(NOW - 30, NOW)).toBe('just now')
    expect(ago(NOW - 2 * HOUR, NOW)).toBe('2 h ago')
    expect(ago(NOW - 30 * HOUR, NOW)).toBe('yesterday')
    expect(ago(NOW - 4 * DAY, NOW)).toBe('4 days ago')
    expect(ago(NOW - 90 * DAY, NOW)).toMatch(/^on /)
  })
})

describe('awaiting reply', () => {
  it('shows from 3 to 14 days after your message', () => {
    expect(awaitingDays(row(2, 'Is 10:30 possible?'), NOW)).toBe(0)
    expect(awaitingDays(row(3, 'Is 10:30 possible?'), NOW)).toBe(3)
    expect(awaitingDays(row(14, 'Is 10:30 possible?'), NOW)).toBe(14)
    expect(awaitingDays(row(215, 'Is 10:30 possible?'), NOW)).toBe(0)
  })

  it('leaves out a thank-you, a message of theirs and a conversation of one', () => {
    expect(awaitingDays(row(5, "Thanks, that's all I needed."), NOW)).toBe(0)
    expect(awaitingDays(row(5, 'Is 10:30 possible?', false), NOW)).toBe(0)
    expect(awaitingDays(row(5, 'Is 10:30 possible?', true, 1), NOW)).toBe(0)
  })

  it('reads only your own words for a thank-you', () => {
    expect(ownWords('Thanks! From: Sam Porter Sent: Thursday')).toBe('Thanks!')
    expect(ownWords('Great. On Mon, 7 Dec 2026, Sam wrote: > hi')).toBe('Great.')
    expect(isThanks('Thanks! From: Sam Porter Sent: Thursday, December 3, 2026 2:21 PM To: Me Subject: RE: Kitchen refit quote and more')).toBe(true)
    expect(isThanks('Thanks, could you send the floor plan too?')).toBe(false)
    expect(isThanks('Please find the particulars attached and let me know which day suits you best for a viewing next week')).toBe(false)
  })
})

describe('whose turn it is', () => {
  it('says who wrote last and whether you owe an answer', () => {
    expect(turn([message(true, NOW - 3 * DAY), message(false, NOW - 2 * HOUR, 'Dana Reid')], NOW)).toBe("Dana answered you 2 h ago. You haven't answered yet.")
    expect(turn([message(true, NOW - 4 * DAY), message(false, NOW - 3 * DAY), message(false, NOW - 2 * HOUR)], NOW)).toBe("Sam wrote 2 h ago. You haven't answered yet.")
    expect(turn([message(false, NOW - 3 * DAY), message(true, NOW - 3 * DAY + HOUR)], NOW)).toBe('You replied 3 days ago. No answer yet.')
    expect(turn([message(false, NOW - 300 * DAY), message(true, NOW - 200 * DAY)], NOW)).toMatch(/^You replied on .+\. No answer since\.$/)
    expect(turn([message(false, NOW - 2 * HOUR)], NOW)).toBe('Sam wrote 2 h ago.')
  })

  it('says the time between messages, as an answer when it changes hands', () => {
    expect(gap(message(true, NOW - 20 * HOUR), message(false, NOW - 6 * HOUR))).toBe('answered 14 h later')
    expect(gap(message(false, NOW - 6 * DAY), message(false, NOW))).toBe('6 days later')
  })
})

describe('labels', () => {
  it('names the message a reply answers', () => {
    expect(answering(message(true, NOW - 2 * DAY))).toMatch(/^answering your message of /)
    expect(answering(message(false, NOW - 2 * DAY))).toMatch(/^answering Sam's message of /)
  })

  it('says where a folded history comes from', () => {
    expect(historyLabel({ quoted: 4, history: 3 }, true)).toEqual({ title: 'Quoted history', detail: '4 earlier messages, all in this conversation' })
    // The day is written the way the computer's language writes dates: "3 Dec 2025" or "Dec 3, 2025".
    const day = Date.UTC(2025, 11, 3, 12) / 1000
    expect(historyLabel({ quoted: 1, history: 3, quotedFrom: { name: 'Sam Porter', date: day } }, false)).toEqual({ title: 'Quoted', detail: `Sam Porter, ${dayOf(day)}, not downloaded` })
    expect(historyLabel({ quoted: 2, history: 3 }, false).detail).toBe('2 earlier messages, not downloaded')
  })
})
