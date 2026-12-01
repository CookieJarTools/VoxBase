import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../../shell/Icon'
import type { Project } from './api'
import { progress } from './display'
import { addDays, cycleName, cycleState, daysBetween, PROJECT_STATES, shortDate, toDate, today } from './meta'
import { useIssues } from './store'
import './roadmap.css'

/** How wide a day is at each zoom, in pixels. */
const ZOOMS = [
  { id: 'months', label: 'Months', px: 8 },
  { id: 'quarters', label: 'Quarters', px: 3 },
  { id: 'year', label: 'Year', px: 1.25 }
] as const
type Zoom = (typeof ZOOMS)[number]['id']

/** The width of the column of names; the style sheet reads it as `--roadmap-left`. */
const LEFT = 240
/** Days of room before the first date and after the last. */
const PAD = 21
/** Days either side of today when nothing has a date. */
const BARE = 90
/** How long a bar with one date missing runs before it has faded out. */
const OPEN = 45
/** A bar narrower than this has its label beside it. */
const NARROW = 120

interface Span {
  from: string
  to: string
  /** The end with no date, which fades out. */
  open: 'none' | 'start' | 'end'
}

function spanOf(project: Project): Span | null {
  const { starts, target } = project
  if (starts && target) return starts <= target ? { from: starts, to: target, open: 'none' } : { from: target, to: starts, open: 'none' }
  if (starts) return { from: starts, to: addDays(starts, OPEN), open: 'end' }
  if (target) return { from: addDays(target, -OPEN), to: target, open: 'start' }
  return null
}

function spanTitle(project: Project): string {
  if (project.starts && project.target) return `${shortDate(project.starts)} – ${shortDate(project.target)}`
  if (project.starts) return `From ${shortDate(project.starts)}, no target date`
  if (project.target) return `Until ${shortDate(project.target)}, no start date`
  return 'No dates'
}

const monthLabel = (year: number, month: number) => new Date(year, month - 1, 1).toLocaleDateString('en-GB', { month: 'short' })

export function Roadmap() {
  const loaded = useIssues((state) => state.loaded)
  const projects = useIssues((state) => state.projects)
  const cycles = useIssues((state) => state.cycles)
  const milestones = useIssues((state) => state.milestones)
  const issues = useIssues((state) => state.issues)
  const [zoom, setZoom] = useState<Zoom>('quarters')
  const px = ZOOMS.find((entry) => entry.id === zoom)!.px
  const now = today()

  const scroller = useRef<HTMLDivElement>(null)
  /** The day, counted from the start of the range, to keep in the middle; null for today. */
  const centre = useRef<number | null>(null)

  const rows = useMemo(
    () =>
      [...projects]
        .sort((a, b) => (a.starts ?? '9999').localeCompare(b.starts ?? '9999') || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
        .map((project) => {
          const done = progress(issues.filter((issue) => issue.projectId === project.id && issue.archived === null))
          return {
            project,
            span: spanOf(project),
            done,
            percent: done.total ? Math.round((done.done / done.total) * 100) : 0,
            state: PROJECT_STATES.find((entry) => entry.id === project.state)?.label ?? project.state,
            milestones: milestones.filter((milestone) => milestone.projectId === project.id && milestone.target),
            cycles: cycles.filter((cycle) => cycle.projectId === project.id).sort((a, b) => a.starts.localeCompare(b.starts))
          }
        }),
    [projects, cycles, milestones, issues]
  )

  const range = useMemo(() => {
    const dates: string[] = []
    for (const row of rows) {
      if (row.span) dates.push(row.span.from, row.span.to)
      for (const milestone of row.milestones) dates.push(milestone.target!)
      for (const cycle of row.cycles) dates.push(cycle.starts, cycle.ends)
    }
    const pad = dates.length ? PAD : BARE
    dates.push(now)
    dates.sort()
    // The range starts on the first of a month, so the first tick sits at its edge.
    const start = `${addDays(dates[0], -pad).slice(0, 8)}01`
    const end = addDays(dates[dates.length - 1], pad)
    const months: { year: number; month: number; day: number }[] = []
    let [year, month] = start.split('-').map(Number)
    for (;;) {
      const first = toDate(new Date(year, month - 1, 1))
      if (first > end) break
      months.push({ year, month, day: daysBetween(start, first) })
      if (++month > 12) {
        month = 1
        year += 1
      }
    }
    return { start, days: daysBetween(start, end) + 1, months }
  }, [rows, now])

  const { start, days, months } = range
  const width = Math.round(days * px)
  /** Where a date's day begins, in pixels from the start of the track. */
  const x = (date: string) => daysBetween(start, date) * px
  const todayAt = x(now) + px / 2
  const years = [...new Set(months.map((month) => month.year))].map((year) => {
    const own = months.filter((month) => month.year === year)
    const next = months.find((month) => month.year === year + 1)
    return { year, left: own[0].day * px, width: ((next ? next.day : days) - own[0].day) * px }
  })

  const empty = loaded && projects.length === 0
  const middle = (element: HTMLDivElement) => (element.clientWidth - LEFT) / 2

  // Opens on today, and keeps whatever was in the middle there when the zoom changes.
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const day = centre.current ?? daysBetween(start, now) + 0.5
    element.scrollLeft = day * px - middle(element)
  }, [px, start, now, empty, loaded])

  const changeZoom = (next: Zoom) => {
    const element = scroller.current
    if (element) centre.current = (element.scrollLeft + middle(element)) / px
    setZoom(next)
  }

  const showToday = () => {
    const element = scroller.current
    if (!element) return
    centre.current = null
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    element.scrollTo({ left: todayAt - middle(element), behavior: calm ? 'auto' : 'smooth' })
  }

  const { setScope, setTab, setProjectDialog } = useIssues.getState()
  const openProject = (id: number) => setScope({ kind: 'project', id })
  const setDates = (id: number) => {
    setScope({ kind: 'project', id })
    setTab('overview')
  }

  return (
    <div className="roadmap" style={{ ['--roadmap-left' as string]: `${LEFT}px` }}>
      <div className="bar">
        <div className="bar-title">Roadmap</div>
        <div className="bar-spacer" />
        {!empty && (
          <>
            <div className="segmented" role="group" aria-label="Zoom">
              {ZOOMS.map((entry) => (
                <button key={entry.id} className={zoom === entry.id ? 'on' : ''} aria-pressed={zoom === entry.id} onClick={() => changeZoom(entry.id)}>
                  {entry.label}
                </button>
              ))}
            </div>
            <button className="btn btn-sm btn-ghost" onClick={showToday} title="Scroll to today">
              Today
            </button>
          </>
        )}
      </div>

      {empty && (
        <div className="empty">
          <Icon className="empty-art" name="calendar" size={30} strokeWidth={1.4} />
          <h2>No projects yet</h2>
          <p>The roadmap lays projects out along a timeline, with their milestones and cycles. Create a project and give it dates to see it here.</p>
          <div className="empty-actions">
            <button className="btn btn-primary" onClick={() => setProjectDialog({ project: null })}>
              Create project
            </button>
          </div>
        </div>
      )}

      {loaded && !empty && (
        <div className="roadmap-scroll" ref={scroller}>
          <div className="roadmap-canvas" style={{ width: LEFT + width }}>
            <div className="roadmap-grid" style={{ width }} aria-hidden>
              {months.map((month) => (
                <span key={month.day} className={`roadmap-gridline${month.month === 1 ? ' roadmap-gridline-year' : ''}`} style={{ left: month.day * px }} />
              ))}
            </div>

            <div className="roadmap-head">
              <div className="roadmap-corner">Project</div>
              <div className="roadmap-ticks" style={{ width }}>
                {years.map((year) => (
                  <div key={year.year} className="roadmap-year" style={{ left: year.left, width: year.width }}>
                    <span>{year.year}</span>
                  </div>
                ))}
                {months.map((month) => (
                  <span key={month.day} className="roadmap-month" style={{ left: month.day * px }}>
                    {monthLabel(month.year, month.month)}
                  </span>
                ))}
                <span className="roadmap-today-label" style={{ left: todayAt }}>
                  Today
                </span>
              </div>
            </div>

            {rows.map((row) => {
              const { project, span } = row
              const dot = { ['--dot' as string]: project.color }
              const left = span ? x(span.from) : 0
              const barWidth = span ? Math.max((daysBetween(span.from, span.to) + 1) * px, 6) : 0
              const beside = barWidth < NARROW
              const counted = row.done.total > 0
              const summary = counted ? `${row.done.done} of ${row.done.total} issues done` : 'No issues'
              return (
                <div className="roadmap-group" key={project.id}>
                  <div className="roadmap-row">
                    <div className="roadmap-name">
                      <button className="roadmap-name-button" onClick={() => openProject(project.id)} title={`Open ${project.name}`}>
                        <span className="nav-dot" style={dot} />
                        <span className="roadmap-name-text">{project.name}</span>
                      </button>
                      <span className="roadmap-state">{row.state}</span>
                    </div>
                    <div className="roadmap-track" style={{ width }}>
                      {span ? (
                        <>
                          <button
                            className={`roadmap-bar roadmap-bar-open-${span.open}`}
                            style={{ ...dot, left, width: barWidth }}
                            onClick={() => openProject(project.id)}
                            title={`${project.name} · ${spanTitle(project)} · ${summary}`}
                          >
                            <span className="roadmap-bar-back">
                              <span className="roadmap-bar-fill" style={{ width: `${row.percent}%` }} />
                            </span>
                            {!beside && <span className="roadmap-bar-label">{project.name}</span>}
                            {!beside && counted && <span className="roadmap-bar-percent">{row.percent}%</span>}
                          </button>
                          {beside && (
                            <span className="roadmap-beside" style={{ left: left + barWidth + 8 }} aria-hidden>
                              {project.name}
                              {counted && <small>{row.percent}%</small>}
                            </span>
                          )}
                        </>
                      ) : (
                        <button className="btn btn-sm btn-ghost roadmap-set" onClick={() => setDates(project.id)} title={`Set a start and target date for ${project.name}`}>
                          Set dates
                        </button>
                      )}
                      {row.milestones.map((milestone) => (
                        <span
                          key={milestone.id}
                          className="roadmap-milestone"
                          role="img"
                          style={{ left: x(milestone.target!) + px / 2 }}
                          title={`${milestone.name} · ${shortDate(milestone.target!)}`}
                          aria-label={`Milestone ${milestone.name}, ${shortDate(milestone.target!)}`}
                        />
                      ))}
                    </div>
                  </div>

                  {row.cycles.length > 0 && (
                    <div className="roadmap-row roadmap-row-cycles">
                      <div className="roadmap-name roadmap-name-sub">Cycles</div>
                      <div className="roadmap-track" style={{ width }}>
                        {row.cycles.map((cycle) => {
                          const state = cycleState(cycle)
                          const name = cycleName(cycle)
                          return (
                            <button
                              key={cycle.id}
                              className={`roadmap-cycle roadmap-cycle-${state}`}
                              style={{ left: x(cycle.starts), width: Math.max((daysBetween(cycle.starts, cycle.ends) + 1) * px - 2, 4) }}
                              onClick={() => setScope({ kind: 'cycle', id: cycle.id })}
                              title={`${name} · ${shortDate(cycle.starts)} – ${shortDate(cycle.ends)}${state === 'current' ? ' · Current cycle' : ''}`}
                              aria-current={state === 'current' ? 'true' : undefined}
                            >
                              {name}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}

            {/* Carries the column of names down to the bottom of the window. */}
            <div className="roadmap-row roadmap-row-rest">
              <div className="roadmap-name" />
            </div>

            <span className="roadmap-today" style={{ left: LEFT + todayAt }} aria-hidden />
          </div>
        </div>
      )}
    </div>
  )
}
