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

export const longDate = (seconds: number) => full.format(new Date(seconds * 1000))

export const person = ([name, address]: Person) => name || address
export const people = (list: Person[]) => list.map(person).join(', ')

export function initial(name: string): string {
  const letter = [...name.trim()].find((char) => /\p{L}|\p{N}/u.test(char))
  return (letter ?? '?').toUpperCase()
}

export const thousands = (count: number) => count.toLocaleString()
