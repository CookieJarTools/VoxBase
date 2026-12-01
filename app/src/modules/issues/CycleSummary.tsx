import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import type { Cycle, Issue } from './api'
import { progress } from './display'
import { addDays, dateOf, daysBetween, shortDate, today } from './meta'
import { useIssues } from './store'
import './insights.css'

const number = (value: number) => String(Math.round(value * 10) / 10)
const percent = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '–')
const days = (count: number) => `${count} ${count === 1 ? 'day' : 'days'}`
const key = (colour: string) => ({ '--key': colour }) as CSSProperties

/** Where a cycle stands against today, in words. */
function standing(cycle: Cycle, now: string): string {
  if (now < cycle.starts) {
    const until = daysBetween(now, cycle.starts)
    return until === 1 ? 'Starts tomorrow' : `Starts in ${days(until)}`
  }
  if (now > cycle.ends) return `Ended ${days(daysBetween(cycle.ends, now))} ago`
  const left = daysBetween(now, cycle.ends)
  return left === 0 ? 'Ends today' : `${days(left)} left`
}

/** The width an element has been given, so the chart can be drawn to fit it without scaling its text. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.clientWidth)
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

/** A cycle at a glance: when it runs, how much of it is done, and how the work has burned up. */
export function CycleSummary({ cycle }: { cycle: Cycle }) {
  const all = useIssues((state) => state.issues)
  const issues = useMemo(() => all.filter((issue) => issue.cycleId === cycle.id && issue.archived === null), [all, cycle.id])
  const now = today()
  const { total, started, done, points, pointsDone } = progress(issues)
  const pointsStarted = issues.filter((issue) => issue.statusKind === 'started').reduce((sum, issue) => sum + (issue.estimate ?? 0), 0)
  const estimated = issues.some((issue) => issue.estimate !== null)

  const stats = [
    { label: 'Scope', count: total, share: null, points, pointsShare: null },
    { label: 'Started', count: started, share: percent(started, total), points: pointsStarted, pointsShare: percent(pointsStarted, points) },
    { label: 'Completed', count: done, share: percent(done, total), points: pointsDone, pointsShare: percent(pointsDone, points) }
  ]

  return (
    <div className="cycle-summary">
      <div className="cycle-summary-when">
        <span className="cycle-summary-dates">
          {shortDate(cycle.starts)} – {shortDate(cycle.ends)}
        </span>
        <span className="cycle-summary-left">{standing(cycle, now)}</span>
      </div>
      <div className="cycle-summary-stats">
        {stats.map((stat) => (
          <div key={stat.label} className="cycle-summary-stat">
            <span className="cycle-summary-stat-label">{stat.label}</span>
            <span className="cycle-summary-stat-value">
              {stat.count}
              <span>{stat.share ?? (stat.count === 1 ? 'issue' : 'issues')}</span>
            </span>
            <span className="cycle-summary-stat-points">{estimated ? `${number(stat.points)} pts${stat.pointsShare ? ` · ${stat.pointsShare}` : ''}` : 'No estimates'}</span>
          </div>
        ))}
      </div>
      <BurnUp cycle={cycle} issues={issues} now={now} byPoints={estimated} />
    </div>
  )
}

interface Day {
  date: string
  scope: number
  /** Null for a day that hasn't come yet. */
  completed: number | null
}

/** Scope and completed work on each day of the cycle. Cancelled issues are left out, as they are from the figures. */
function daysOf(cycle: Cycle, issues: Issue[], now: string, byPoints: boolean): Day[] {
  const counted = issues.filter((issue) => issue.statusKind !== 'cancelled').map((issue) => ({ weight: byPoints ? (issue.estimate ?? 0) : 1, created: dateOf(issue.created), completed: issue.completed === null ? null : dateOf(issue.completed) }))
  const length = Math.max(1, daysBetween(cycle.starts, cycle.ends) + 1)
  return Array.from({ length }, (_, index) => {
    const date = addDays(cycle.starts, index)
    const sum = (list: typeof counted) => list.reduce((total, issue) => total + issue.weight, 0)
    return {
      date,
      scope: sum(counted.filter((issue) => issue.created <= date)),
      completed: date > now ? null : sum(counted.filter((issue) => issue.created <= date && issue.completed !== null && issue.completed <= date))
    }
  })
}

function BurnUp({ cycle, issues, now, byPoints }: { cycle: Cycle; issues: Issue[]; now: string; byPoints: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const series = useMemo(() => daysOf(cycle, issues, now, byPoints), [cycle, issues, now, byPoints])

  const height = 70
  const box = { left: 26, right: 6, top: 6, bottom: 16 }
  const plotWidth = Math.max(0, width - box.left - box.right)
  const plotHeight = height - box.top - box.bottom
  const last = series.length - 1
  const final = series[last].scope
  const top = Math.max(1, ...series.map((day) => day.scope))
  const x = (index: number) => box.left + (last === 0 ? 0 : (index / last) * plotWidth)
  const y = (value: number) => box.top + plotHeight - (value / top) * plotHeight
  const line = (values: number[]) => values.map((value, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)} ${y(value).toFixed(1)}`).join(' ')
  const completed = series.flatMap((day) => (day.completed === null ? [] : [day.completed]))
  const todayAt = now >= cycle.starts && now <= cycle.ends ? daysBetween(cycle.starts, now) : null
  const unit = byPoints ? 'pts' : 'issues'

  const track = (event: PointerEvent<SVGSVGElement>) => {
    const at = event.clientX - event.currentTarget.getBoundingClientRect().left
    setHover(Math.max(0, Math.min(last, Math.round(((at - box.left) / (plotWidth || 1)) * last))))
  }
  const day = hover === null ? null : series[hover]
  const tip: CSSProperties | undefined = hover === null ? undefined : x(hover) > width / 2 ? { right: width - x(hover) + 8, top: 0 } : { left: x(hover) + 8, top: 0 }
  const snap = (value: number) => Math.round(value) + 0.5

  return (
    <div className="cycle-summary-burn">
      <div className="cycle-summary-legend">
        <span className="cycle-summary-key" style={key('var(--accent)')}>
          Scope
        </span>
        <span className="cycle-summary-key" style={key('var(--ok)')}>
          Completed
        </span>
        <span className="cycle-summary-key dashed" style={key('var(--text-faint)')}>
          Ideal
        </span>
        {todayAt !== null && (
          <span className="cycle-summary-key mark" style={key('var(--warn)')}>
            Today
          </span>
        )}
      </div>
      <div className="cycle-summary-chart" ref={ref}>
        {width > 0 && (
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={`Burn-up in ${byPoints ? 'estimate points' : 'issues'}: ${number(completed[completed.length - 1] ?? 0)} of ${number(final)} completed.`}
            onPointerMove={track}
            onPointerLeave={() => setHover(null)}
          >
            <line className="cycle-summary-grid" x1={box.left} x2={width - box.right} y1={snap(y(top))} y2={snap(y(top))} />
            <line className="cycle-summary-axis" x1={box.left} x2={width - box.right} y1={snap(y(0))} y2={snap(y(0))} />
            <text x={box.left - 6} y={y(top)} textAnchor="end" dominantBaseline="middle">
              {number(top)}
            </text>
            <text x={box.left - 6} y={y(0)} textAnchor="end" dominantBaseline="middle">
              0
            </text>
            <text x={box.left} y={height - 2}>
              {shortDate(cycle.starts)}
            </text>
            <text x={width - box.right} y={height - 2} textAnchor="end">
              {shortDate(cycle.ends)}
            </text>
            {todayAt !== null && <line className="cycle-summary-today" x1={snap(x(todayAt))} x2={snap(x(todayAt))} y1={box.top} y2={box.top + plotHeight} />}
            {hover !== null && <line className="cycle-summary-cross" x1={snap(x(hover))} x2={snap(x(hover))} y1={box.top} y2={box.top + plotHeight} />}
            {last > 0 && <path className="cycle-summary-ideal" d={`M${x(0)} ${y(0)} L${x(last)} ${y(final)}`} />}
            {last > 0 && <path className="cycle-summary-line cycle-summary-scope" d={line(series.map((entry) => entry.scope))} />}
            {completed.length > 1 && <path className="cycle-summary-line cycle-summary-completed" d={line(completed)} />}
            {completed.length > 0 && <circle className="cycle-summary-point cycle-summary-completed" cx={x(completed.length - 1)} cy={y(completed[completed.length - 1])} r={4} />}
            {day && <circle className="cycle-summary-point cycle-summary-scope" cx={x(hover!)} cy={y(day.scope)} r={4} />}
            {day && day.completed !== null && <circle className="cycle-summary-point cycle-summary-completed" cx={x(hover!)} cy={y(day.completed)} r={4} />}
          </svg>
        )}
        {day && (
          <div className="cycle-summary-tip" style={tip}>
            <span className="cycle-summary-tip-title">
              {shortDate(day.date)} · {unit}
            </span>
            <i style={key('var(--accent)')} />
            <b>{number(day.scope)}</b>
            <span>Scope</span>
            {day.completed !== null && (
              <>
                <i style={key('var(--ok)')} />
                <b>{number(day.completed)}</b>
                <span>Completed</span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
