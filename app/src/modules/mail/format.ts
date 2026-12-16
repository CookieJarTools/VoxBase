import type { Person } from './types'

const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' })
const dayMonth = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })
const dayMonthYear = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const full = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** The time today, the weekday this week, the date before that. Takes seconds since 1970. */
export function shortDate(seconds: number): string {
  const date = new Date(seconds * 1000)
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (date.getTime() >= midnight && date <= now) return time.format(date)
  if (date <= now && midnight - date.getTime() < 6 * 86_400_000) return weekday.format(date)
  return date.getFullYear() === now.getFullYear() ? dayMonth.format(date) : dayMonthYear.format(date)
}

/** The day alone, as said of an earlier message: "today", "yesterday", "9 Dec", "9 Dec 2025". */
export function dayOf(seconds: number, now = new Date()): string {
  const date = new Date(seconds * 1000)
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (date.getTime() >= midnight && date.getTime() < midnight + 86_400_000) return 'today'
  if (date.getTime() >= midnight - 86_400_000 && date.getTime() < midnight) return 'yesterday'
  return date.getFullYear() === now.getFullYear() ? dayMonth.format(date) : dayMonthYear.format(date)
}

export const longDate = (seconds: number) => full.format(new Date(seconds * 1000))

export const person = ([name, address]: Person) => name || address
export const people = (list: Person[]) => list.map(person).join(', ')

export function initial(name: string): string {
  const letter = [...name.trim()].find((char) => /\p{L}|\p{N}/u.test(char))
  return (letter ?? '?').toUpperCase()
}

export const thousands = (count: number) => count.toLocaleString()

/** What to call someone in a list of several: the first name, or the part of the address before the @. "Smith, Ann" is Ann. */
export function firstName(name: string, address: string): string {
  const trimmed = name.trim()
  if (!trimmed || trimmed.includes('@')) return address.split('@')[0] || address
  if (trimmed.includes(', ')) return trimmed.split(', ')[1].split(/\s+/)[0] || trimmed
  return trimmed.split(/\s+/)[0]
}

/** Days since a time in seconds, rounded down. */
export const daysSince = (seconds: number, now = Date.now()) => Math.floor((now / 1000 - seconds) / 86_400)
