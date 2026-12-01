import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../shell/Icon'
import type { Issue, Kind } from './api'
import { group, progress, type Group, type GroupBy } from './display'
import { addDays, dateOf, daysBetween, isOpen, PriorityIcon, shortDate, StatusIcon, today } from './meta'
import { contextOf, projectOf, useIssues } from './store'
import './insights.css'

type Measure = 'count' | 'estimate'

const MEASURES: { id: Measure; label: string }[] = [
  { id: 'count', label: 'Issue count' },
  { id: 'estimate', label: 'Estimate' }
]

const SLICES: { id: GroupBy; label: string }[] = [
  { id: 'status', label: 'Status' },
  { id: 'priority', label: 'Priority' },
  { id: 'project', label: 'Project' },
  { id: 'cycle', label: 'Cycle' },
  { id: 'label', label: 'Label' },
  { id: 'milestone', label: 'Milestone' }
]

/** A status bar wears what its circle wears. */
const KIND_COLOUR: Record<Kind, string> = {
  backlog: 'var(--text-faint)',
  unstarted: 'var(--text-dim)',
  started: 'var(--warn)',
  completed: 'var(--accent)',
  cancelled: 'var(--text-faint)'
}

const WEEKS = 12
const DAY = 86_400_000

/** At most one decimal, and none when it would be a zero. */
const number = (value: number) => String(Math.round(value * 10) / 10)
const percent = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '–')
const plural = (count: number, one: string, many = `${one}s`) => `${number(count)} ${count === 1 ? one : many}`
const points = (issues: Issue[]) => issues.reduce((sum, issue) => sum + (issue.estimate ?? 0), 0)

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** The width an element has been given, so a chart can be drawn to fit it without scaling its text. */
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

/** Round axis values from zero to at least `max`, in whole numbers. */
function ticks(max: number): number[] {
  const rough = Math.max(max, 1) / 4
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = Math.max(1, [1, 2, 5, 10].map((times) => times * power).find((size) => size >= rough) ?? 1)
  const top = Math.max(step, Math.ceil(max / step) * step)
  const values: number[] = []
  for (let value = 0; value <= top; value += step) values.push(value)
  return values
}

/** What the current view's issues add up to, as charts. */
export function Insights({ issues }: { issues: Issue[] }) {
  if (issues.length === 0) {
    return (
      <div className="scroll">
        <div className="empty">
          <Icon className="empty-art" name="chart" size={30} strokeWidth={1.4} />
          <h2>Nothing to chart</h2>
          <p>No issues match this view. Clear a filter or show closed issues to see how they add up.</p>
        </div>
      </div>
    )
  }
  return (
    <div className="scroll">
      <div className="insights">
        <Tiles issues={issues} />
        <Breakdown issues={issues} />
        <Throughput issues={issues} />
      </div>
    </div>
  )
}

function Tiles({ issues }: { issues: Issue[] }) {
  const done = issues.filter((issue) => issue.statusKind === 'completed')
  const { total } = progress(issues)
  const days = median(done.filter((issue) => issue.completed !== null).map((issue) => (issue.completed! - issue.created) / DAY))
  const estimated = issues.filter((issue) => issue.estimate !== null).length
  const tiles: { label: string; value: string; note?: string }[] = [
    { label: 'Issues shown', value: String(issues.length) },
    { label: 'Open', value: String(issues.filter(isOpen).length) },
    { label: 'Completed', value: String(done.length) },
    { label: 'Completion rate', value: percent(done.length, total), note: total < issues.length ? 'Cancelled issues left out' : undefined },
    { label: 'Estimate', value: number(points(issues)), note: `points across ${plural(estimated, 'issue')}` },
    { label: 'Median time to complete', value: days === null ? '–' : number(days), note: days === null ? 'Nothing completed' : days === 1 ? 'day' : 'days' }
  ]
  return (
    <div className="insights-tiles">
      {tiles.map((tile) => (
        <div key={tile.label} className="insights-tile">
          <span className="insights-tile-label">{tile.label}</span>
          <span className="insights-tile-value">{tile.value}</span>
          {tile.note && <span className="insights-tile-note">{tile.note}</span>}
        </div>
      ))}
    </div>
  )
}

function Mark({ mark }: { mark: Group['mark'] }) {
  if (mark.type === 'status') return <StatusIcon kind={mark.kind} progress={mark.progress} color={mark.color || undefined} />
  if (mark.type === 'priority') return <PriorityIcon priority={mark.priority} />
  if (mark.type === 'dot') return <span className={`insights-dot${mark.round ? ' round' : ''}`} style={{ background: mark.color }} />
  return null
}

function barColour(mark: Group['mark']): string | undefined {
  if (mark.type === 'dot') return mark.color
  if (mark.type === 'status') return mark.color || KIND_COLOUR[mark.kind]
  return undefined
}

function Breakdown({ issues }: { issues: Issue[] }) {
  const [measure, setMeasure] = useState<Measure>('count')
  const [groupBy, setGroupBy] = useState<GroupBy>('status')
  // Subscribed to, so a renamed label or a recoloured project redraws the bars.
  const data = useIssues(
    useShallow((state) => ({
      issues: state.issues,
      projects: state.projects,
      statuses: state.statuses,
      labels: state.labels,
      cycles: state.cycles,
      milestones: state.milestones,
      relations: state.relations,
      scope: state.scope,
      views: state.views
    }))
  )
  const groups = group(issues, { groupBy, orderBy: 'priority', showEmpty: false }, contextOf(data), projectOf(data))
  const valueOf = (list: Issue[]) => (measure === 'count' ? list.length : points(list))
  const whole = valueOf(issues)
  const longest = Math.max(1, ...groups.map((entry) => valueOf(entry.issues)))
  const unit = measure === 'count' ? 'issue' : 'point'

  return (
    <section className="insights-section">
      <div className="insights-head">
        <h3 className="insights-title">Breakdown</h3>
        <div className="insights-control">
          Measure
          <div className="segmented">
            {MEASURES.map((entry) => (
              <button key={entry.id} className={measure === entry.id ? 'on' : ''} aria-pressed={measure === entry.id} onClick={() => setMeasure(entry.id)}>
                {entry.label}
              </button>
            ))}
          </div>
        </div>
        <div className="insights-control">
          Slice by
          <div className="segmented">
            {SLICES.map((entry) => (
              <button key={entry.id} className={groupBy === entry.id ? 'on' : ''} aria-pressed={groupBy === entry.id} onClick={() => setGroupBy(entry.id)}>
                {entry.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="insights-bars">
        {groups.map((entry) => {
          const value = valueOf(entry.issues)
          return (
            <div key={entry.key} className="insights-bar-row" title={`${entry.label}: ${plural(value, unit)}, ${percent(value, whole)} of ${plural(whole, unit)} shown`}>
              <div className="insights-bar-name">
                <Mark mark={entry.mark} />
                <span>{entry.label}</span>
              </div>
              <div className="insights-bar-track">
                <div className={`insights-bar-fill${value === 0 ? ' zero' : ''}`} style={{ width: `${(value / longest) * 100}%`, background: barColour(entry.mark) }} />
              </div>
              <span className="insights-bar-value">{number(value)}</span>
              <span className="insights-bar-share">{percent(value, whole)}</span>
            </div>
          )
        })}
      </div>
      {measure === 'estimate' && whole === 0 && <p className="insights-note">None of these issues has an estimate.</p>}
      {groupBy === 'label' && <p className="insights-note">An issue with several labels counts under each of them, so shares can add up to more than 100%.</p>}
    </section>
  )
}

interface Week {
  starts: string
  created: number
  completed: number
}

/** The last twelve weeks, Monday to Sunday, ending with this one. */
function weeksOf(issues: Issue[]): Week[] {
  const now = new Date()
  const monday = addDays(today(), -((now.getDay() + 6) % 7))
  const first = addDays(monday, -7 * (WEEKS - 1))
  const weeks: Week[] = Array.from({ length: WEEKS }, (_, index) => ({ starts: addDays(first, index * 7), created: 0, completed: 0 }))
  const weekOf = (time: number) => weeks[Math.floor(daysBetween(first, dateOf(time)) / 7)] as Week | undefined
  for (const issue of issues) {
    const created = weekOf(issue.created)
    if (created) created.created += 1
    const completed = issue.completed === null ? undefined : weekOf(issue.completed)
    if (completed) completed.completed += 1
  }
  return weeks
}

function Throughput({ issues }: { issues: Issue[] }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const weeks = weeksOf(issues)
  const created = weeks.reduce((sum, week) => sum + week.created, 0)
  const completed = weeks.reduce((sum, week) => sum + week.completed, 0)

  const height = 220
  const box = { left: 30, right: 14, top: 10, bottom: 24 }
  const plotWidth = Math.max(0, width - box.left - box.right)
  const plotHeight = height - box.top - box.bottom
  const axis = ticks(Math.max(...weeks.map((week) => Math.max(week.created, week.completed))))
  const top = axis[axis.length - 1]
  const step = plotWidth / (WEEKS - 1)
  const x = (index: number) => box.left + index * step
  const y = (value: number) => box.top + plotHeight - (value / top) * plotHeight
  const path = (key: 'created' | 'completed') => weeks.map((week, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)} ${y(week[key]).toFixed(1)}`).join(' ')
  // Every week is labelled while the labels fit side by side.
  const every = step >= 46 ? 1 : step >= 23 ? 2 : 4

  const track = (event: PointerEvent<SVGSVGElement>) => {
    const at = event.clientX - event.currentTarget.getBoundingClientRect().left
    setHover(Math.max(0, Math.min(WEEKS - 1, Math.round((at - box.left) / (step || 1)))))
  }
  const week = hover === null ? null : weeks[hover]
  const tip: CSSProperties | undefined = hover === null ? undefined : hover > WEEKS / 2 ? { right: width - x(hover) + 10, top: box.top } : { left: x(hover) + 10, top: box.top }

  return (
    <section className="insights-section">
      <div className="insights-head">
        <h3 className="insights-title">Created and completed</h3>
        <div className="insights-legend">
          <span className="insights-key" style={{ '--key': 'var(--accent)' } as CSSProperties}>
            Created
          </span>
          <span className="insights-key" style={{ '--key': 'var(--ok)' } as CSSProperties}>
            Completed
          </span>
          <span className="insights-note">Last {WEEKS} weeks</span>
        </div>
      </div>
      <div className="insights-chart" ref={ref}>
        {width > 0 && (
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={`Issues created and completed in each of the last ${WEEKS} weeks: ${created} created and ${completed} completed in all.`}
            onPointerMove={track}
            onPointerLeave={() => setHover(null)}
          >
            {axis.map((value) => (
              <g key={value}>
                <line className={value === 0 ? 'insights-axis' : 'insights-grid'} x1={box.left} x2={width - box.right} y1={Math.round(y(value)) + 0.5} y2={Math.round(y(value)) + 0.5} />
                <text x={box.left - 8} y={y(value)} textAnchor="end" dominantBaseline="middle">
                  {value}
                </text>
              </g>
            ))}
            {weeks.map(
              (entry, index) =>
                (WEEKS - 1 - index) % every === 0 && (
                  <text key={entry.starts} x={x(index)} y={height - 6} textAnchor={index === WEEKS - 1 ? 'end' : index === 0 ? 'start' : 'middle'}>
                    {shortDate(entry.starts)}
                  </text>
                )
            )}
            {hover !== null && <line className="insights-cross" x1={Math.round(x(hover)) + 0.5} x2={Math.round(x(hover)) + 0.5} y1={box.top} y2={box.top + plotHeight} />}
            <path className="insights-line insights-created" d={path('created')} />
            <path className="insights-line insights-completed" d={path('completed')} />
            {weeks.map((entry, index) => (
              <g key={entry.starts}>
                {/* The whole column answers the pointer, not only the dots. */}
                <rect x={x(index) - step / 2} y={box.top} width={Math.max(step, 1)} height={plotHeight} fill="transparent" />
                {(hover === index || index === WEEKS - 1) && (
                  <>
                    <circle className="insights-point insights-created" cx={x(index)} cy={y(entry.created)} r={4} />
                    <circle className="insights-point insights-completed" cx={x(index)} cy={y(entry.completed)} r={4} />
                  </>
                )}
              </g>
            ))}
          </svg>
        )}
        {week && (
          <div className="insights-tip" style={tip}>
            <span className="insights-tip-title">
              {shortDate(week.starts)} – {shortDate(addDays(week.starts, 6))}
            </span>
            <i style={{ '--key': 'var(--accent)' } as CSSProperties} />
            <b>{week.created}</b>
            <span>Created</span>
            <i style={{ '--key': 'var(--ok)' } as CSSProperties} />
            <b>{week.completed}</b>
            <span>Completed</span>
          </div>
        )}
      </div>
    </section>
  )
}
