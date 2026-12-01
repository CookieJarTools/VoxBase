import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { fuzzy } from '../../lib/format'
import { Icon } from '../../shell/Icon'
import type { Issue, Status } from './api'
import { COLOURS, cycleName, cycleState, PRIORITIES, PriorityIcon, shortDate, STATUSES, StatusIcon, SWATCHES } from './meta'
import { useIssues, type PickerOption, type PickerRequest } from './store'

/** A small searchable list that opens beside what was clicked: the way every property of an issue is set. */
export function Picker() {
  const request = useIssues((s) => s.picker)
  if (!request) return null
  return <PickerPanel key={`${request.x}:${request.y}:${request.placeholder}`} request={request} />
}

function PickerPanel({ request }: { request: PickerRequest }) {
  const close = () => useIssues.getState().setPicker(null)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const [selected, setSelected] = useState(request.selected)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const restore = useRef(document.activeElement)

  const matches = useMemo(() => {
    if (!query.trim()) return request.options
    return request.options
      .map((option) => ({ option, score: fuzzy(query, option.label) }))
      .filter((match) => match.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((match) => match.option)
  }, [request.options, query])

  const name = query.trim()
  const canCreate = !!request.onCreate && !!name && !request.options.some((option) => option.label.toLowerCase() === name.toLowerCase())
  const count = matches.length + (canCreate ? 1 : 0)

  // Keep the panel on screen: flip above or shift left when it would run off the edge.
  useLayoutEffect(() => {
    if (!ref.current) return
    const { width, height } = ref.current.getBoundingClientRect()
    const left = Math.max(8, Math.min(request.x, window.innerWidth - width - 8))
    const top = request.y + height > window.innerHeight - 8 ? Math.max(8, request.y - height - 36) : request.y
    setPosition({ left, top })
  }, [request, count])

  // The panel is hidden until it has been placed, and a hidden field can't take focus.
  const input = useRef<HTMLInputElement>(null)
  const placed = position !== null
  useEffect(() => {
    if (placed) input.current?.focus()
  }, [placed])

  useEffect(() => setAt(0), [query])
  useEffect(() => {
    ref.current?.querySelector('.picker-item.on')?.scrollIntoView({ block: 'nearest' })
  }, [at])
  // Give the keyboard back to whatever opened the picker.
  useEffect(() => () => (restore.current as HTMLElement | null)?.focus?.(), [])

  const pick = (option: PickerOption) => {
    if (request.multi) {
      const on = !selected.includes(option.id)
      setSelected(on ? [...selected, option.id] : selected.filter((id) => id !== option.id))
      request.onPick(option.id, on)
    } else {
      close()
      request.onPick(option.id, true)
    }
  }
  const create = () => {
    request.onCreate?.(name)
    if (request.multi) setQuery('')
    else close()
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') setAt((index) => Math.min(index + 1, count - 1))
    else if (event.key === 'ArrowUp') setAt((index) => Math.max(index - 1, 0))
    else if (event.key === 'Enter') at < matches.length ? pick(matches[at]) : canCreate && create()
    else if (event.key === 'Escape') close()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div className="menu-layer" onMouseDown={close}>
      <div
        ref={ref}
        className="menu picker"
        role="dialog"
        aria-label={request.placeholder}
        style={position ?? { left: request.x, top: request.y, visibility: 'hidden' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <input ref={input} className="picker-input" value={query} placeholder={request.placeholder} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey} />
        <div className="picker-list" role="listbox" aria-multiselectable={request.multi}>
          {matches.map((option, index) => {
            const on = selected.includes(option.id)
            return (
              <button
                key={String(option.id)}
                role="option"
                aria-selected={on}
                className={`menu-item picker-item ${index === at ? 'on' : ''}`}
                onMouseMove={() => setAt(index)}
                onClick={() => pick(option)}
              >
                {option.icon}
                <span className="picker-label">{option.label}</span>
                {option.hint && <span className="hint">{option.hint}</span>}
                {on && <Icon className="picker-check" name="check" size={14} />}
              </button>
            )
          })}
          {canCreate && (
            <button className={`menu-item picker-item ${at === matches.length ? 'on' : ''}`} onMouseMove={() => setAt(matches.length)} onClick={create}>
              <Icon name="plus" size={14} />
              <span className="picker-label">Create “{name}”</span>
            </button>
          )}
          {count === 0 && <div className="picker-empty">Nothing matches</div>}
        </div>
      </div>
    </div>
  )
}

type Anchor = MouseEvent | Element | null

/** Where a picker opens: under the element clicked, or under the focused row when opened by a key. */
function anchor(from: Anchor): { x: number; y: number } {
  const element = from instanceof Element ? from : from ? from.currentTarget : document.activeElement
  if (from && !(from instanceof Element)) {
    from.preventDefault()
    from.stopPropagation()
  }
  const rect = element?.getBoundingClientRect()
  if (!rect || (rect.width === 0 && rect.height === 0)) return { x: window.innerWidth / 2 - 120, y: window.innerHeight / 3 }
  return { x: rect.left, y: rect.bottom + 4 }
}

const dot = (color: string) => <span className="nav-dot" style={{ ['--dot' as string]: color }} />

export function pickColour(from: Anchor, current: string, onPick: (colour: string) => void) {
  useIssues.getState().setPicker({
    ...anchor(from),
    placeholder: 'Choose a colour',
    options: COLOURS.map((colour) => ({ id: colour.value, label: colour.name, icon: dot(colour.value) })),
    selected: [current],
    onPick: (id) => onPick(id as string)
  })
}

export function pickStatus(from: Anchor, current: Status, onPick: (status: Status) => void) {
  useIssues.getState().setPicker({
    ...anchor(from),
    placeholder: 'Set status',
    options: STATUSES.map((status) => ({ id: status.id, label: status.label, icon: <StatusIcon status={status.id} /> })),
    selected: [current],
    onPick: (id) => onPick(id as Status)
  })
}

export function pickPriority(from: Anchor, current: number, onPick: (priority: number) => void) {
  useIssues.getState().setPicker({
    ...anchor(from),
    placeholder: 'Set priority',
    options: PRIORITIES.map((priority) => ({ id: priority.id, label: priority.label, icon: <PriorityIcon priority={priority.id} /> })),
    selected: [current],
    onPick: (id) => onPick(id as number)
  })
}

export function pickLabels(from: Anchor, current: number[], onChange: (labels: number[]) => void) {
  const store = useIssues.getState()
  let labels = current
  const position = anchor(from)
  const open = () =>
    useIssues.getState().setPicker({
      ...position,
      placeholder: 'Add labels',
      options: useIssues.getState().labels.map((label) => ({ id: label.id, label: label.name, icon: dot(label.color) })),
      selected: labels,
      multi: true,
      onPick: (id, on) => {
        labels = on ? [...labels, id as number] : labels.filter((label) => label !== id)
        onChange(labels)
      },
      onCreate: (name) => {
        void store.createLabel(name, SWATCHES[useIssues.getState().labels.length % SWATCHES.length]).then((label) => {
          if (!label) return
          labels = [...labels, label.id]
          onChange(labels)
          // Reopen so the new label shows, ticked.
          open()
        })
      }
    })
  open()
}

export function pickProject(from: Anchor, current: number | null, onPick: (project: number) => void) {
  useIssues.getState().setPicker({
    ...anchor(from),
    placeholder: 'Move to project',
    options: useIssues.getState().projects.map((project) => ({ id: project.id, label: project.name, icon: dot(project.color), hint: project.key })),
    selected: [current],
    onPick: (id) => onPick(id as number)
  })
}

export function pickCycle(from: Anchor, projectId: number, current: number | null, onPick: (cycle: number | null) => void) {
  const cycles = useIssues.getState().cycles.filter((cycle) => cycle.projectId === projectId && (cycleState(cycle) !== 'past' || cycle.id === current))
  useIssues.getState().setPicker({
    ...anchor(from),
    placeholder: 'Add to cycle',
    options: [
      { id: null, label: 'No cycle', icon: <Icon name="minus" size={14} /> },
      ...cycles.map((cycle) => ({
        id: cycle.id,
        label: cycleName(cycle),
        icon: <Icon name="cycle" size={14} />,
        hint: `${shortDate(cycle.starts)} – ${shortDate(cycle.ends)}`
      }))
    ],
    selected: [current],
    onPick: (id) => onPick(id as number | null)
  })
}

/** The pickers for one stored issue, each writing its change straight away. */
export const edit = {
  status: (from: Anchor, issue: Issue) => pickStatus(from, issue.status, (status) => void useIssues.getState().patch(issue.id, { status })),
  priority: (from: Anchor, issue: Issue) => pickPriority(from, issue.priority, (priority) => void useIssues.getState().patch(issue.id, { priority })),
  labels: (from: Anchor, issue: Issue) => pickLabels(from, issue.labels, (labels) => void useIssues.getState().patch(issue.id, { labels })),
  project: (from: Anchor, issue: Issue) =>
    pickProject(from, issue.projectId, (projectId) => {
      if (projectId !== issue.projectId) void useIssues.getState().patch(issue.id, { projectId }).then(() => useIssues.getState().load())
    }),
  cycle: (from: Anchor, issue: Issue) => pickCycle(from, issue.projectId, issue.cycleId, (cycleId) => void useIssues.getState().patch(issue.id, { cycleId }))
}
