import type { Cycle, Status } from './api'

export const STATUSES: { id: Status; label: string }[] = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'todo', label: 'Todo' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'in_review', label: 'In review' },
  { id: 'done', label: 'Done' },
  { id: 'cancelled', label: 'Cancelled' }
]

export const PRIORITIES = [
  { id: 0, label: 'No priority' },
  { id: 1, label: 'Urgent' },
  { id: 2, label: 'High' },
  { id: 3, label: 'Medium' },
  { id: 4, label: 'Low' }
]

/** Colours offered for projects and labels. These are data, so they sit outside the theme tokens. */
export const COLOURS = [
  { name: 'Indigo', value: '#6e79d6' },
  { name: 'Teal', value: '#3ba7c4' },
  { name: 'Green', value: '#4cb782' },
  { name: 'Yellow', value: '#d9b44a' },
  { name: 'Orange', value: '#e0884a' },
  { name: 'Red', value: '#e06666' },
  { name: 'Purple', value: '#b58be8' },
  { name: 'Grey', value: '#8f99a8' }
]
export const SWATCHES = COLOURS.map((colour) => colour.value)

export const statusLabel = (status: string) => STATUSES.find((entry) => entry.id === status)?.label ?? status
export const priorityLabel = (priority: number) => PRIORITIES[priority]?.label ?? 'No priority'
export const isOpen = (status: Status) => status !== 'done' && status !== 'cancelled'

/** How far through the workflow each status is, drawn as a slice of the circle. */
const PROGRESS: Record<Status, number> = { backlog: 0, todo: 0, in_progress: 0.5, in_review: 0.75, done: 1, cancelled: 1 }

export function StatusIcon({ status, size = 14 }: { status: Status; size?: number }) {
  const progress = PROGRESS[status]
  const closed = status === 'done' || status === 'cancelled'
  // A pie slice from 12 o'clock, clockwise.
  const angle = progress * 2 * Math.PI
  const slice = `M7 7 L7 3.5 A3.5 3.5 0 ${progress > 0.5 ? 1 : 0} 1 ${7 + 3.5 * Math.sin(angle)} ${7 - 3.5 * Math.cos(angle)} Z`
  return (
    <svg className={`status-icon status-${status}`} width={size} height={size} viewBox="0 0 14 14" aria-hidden>
      {closed ? (
        <>
          <circle cx="7" cy="7" r="6" fill="currentColor" />
          <path
            d={status === 'done' ? 'M4.2 7.2l1.9 1.9 3.7-4' : 'M4.8 4.8l4.4 4.4M9.2 4.8l-4.4 4.4'}
            fill="none"
            stroke="var(--bg)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <>
          <circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={status === 'backlog' ? '1.6 2.2' : undefined} />
          {progress > 0 && <path d={slice} fill="currentColor" />}
        </>
      )}
    </svg>
  )
}

export function PriorityIcon({ priority, size = 14 }: { priority: number; size?: number }) {
  if (priority === 1) {
    return (
      <svg className="priority-icon priority-urgent" width={size} height={size} viewBox="0 0 14 14" aria-hidden>
        <rect x="1" y="1" width="12" height="12" rx="3" fill="currentColor" />
        <path d="M7 3.8v4M7 10.1v.1" stroke="var(--bg)" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  if (priority === 0) {
    return (
      <svg className="priority-icon priority-none" width={size} height={size} viewBox="0 0 14 14" aria-hidden>
        <path d="M2.5 7h1.6M6.2 7h1.6M9.9 7h1.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  // High lights three bars, medium two, low one.
  const lit = 5 - priority
  return (
    <svg className="priority-icon" width={size} height={size} viewBox="0 0 14 14" aria-hidden>
      {[0, 1, 2].map((bar) => (
        <rect key={bar} x={2 + bar * 4} y={9 - bar * 3} width="2.4" height={3 + bar * 3} rx="0.8" fill="currentColor" opacity={bar < lit ? 1 : 0.28} />
      ))}
    </svg>
  )
}

const DAY = 86_400_000

export function today(): string {
  return toDate(new Date())
}

export function toDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number)
  return toDate(new Date(new Date(year, month - 1, day).getTime() + days * DAY + DAY / 2))
}

/** "24 Dec", with the year when it isn't this one. */
export function shortDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  const value = new Date(year, month - 1, day)
  const sameYear = year === new Date().getFullYear()
  return value.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' })
}

export function cycleName(cycle: Cycle): string {
  return cycle.name || `Cycle ${cycle.number}`
}

export function cycleState(cycle: Cycle): 'current' | 'upcoming' | 'past' {
  const now = today()
  return cycle.ends < now ? 'past' : cycle.starts > now ? 'upcoming' : 'current'
}
