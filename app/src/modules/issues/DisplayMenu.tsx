import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../../shell/Icon'
import { DEFAULT_DISPLAY, GROUPS, ORDERS, PROPS, type GroupBy, type OrderBy } from './display'
import { baseOf, closable, useIssues } from './store'

/** How the view is laid out: grouping, ordering, what shows on each row. Each place remembers its own. */
export function DisplayMenu() {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const changed = useIssues((s) => JSON.stringify(s.display) !== JSON.stringify(DEFAULT_DISPLAY))

  const toggle = () => {
    const rect = button.current?.getBoundingClientRect()
    setAt(at || !rect ? null : { x: rect.right, y: rect.bottom + 4 })
  }

  return (
    <>
      <button ref={button} className={`icon-btn ${changed || at ? 'on' : ''}`} title="Display options" aria-haspopup="dialog" aria-expanded={!!at} onClick={toggle}>
        <Icon name="settings" size={15} />
      </button>
      {at && <Panel at={at} close={() => (setAt(null), button.current?.focus())} />}
    </>
  )
}

function Panel({ at, close }: { at: { x: number; y: number }; close(): void }) {
  const display = useIssues((s) => s.display)
  const layout = useIssues((s) => s.layout)
  const showsClosed = useIssues((s) => closable(baseOf(s)))
  const store = useIssues.getState()
  const ref = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState<number | null>(null)

  // Opens under the button, right edges aligned, and stays on screen.
  useLayoutEffect(() => {
    const width = ref.current?.getBoundingClientRect().width ?? 300
    setLeft(Math.max(8, Math.min(at.x - width, window.innerWidth - width - 8)))
    ref.current?.querySelector<HTMLElement>('select')?.focus()
  }, [at])

  // Escape closes it wherever the keyboard happens to be.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close])

  const flag = (label: string, hint: string, on: boolean, set: (on: boolean) => void) => (
    <button className="switch-row display-switch" role="switch" aria-checked={on} onClick={() => set(!on)}>
      <span className="text">
        {label}
        <small>{hint}</small>
      </span>
      <span className={`switch ${on ? 'on' : ''}`} />
    </button>
  )

  return (
    <div className="menu-layer" onMouseDown={close}>
      <div
        ref={ref}
        className="menu display-menu"
        role="dialog"
        aria-label="Display options"
        style={{ left: left ?? at.x, top: at.y, visibility: left === null ? 'hidden' : undefined }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <label className="display-row">
          <span>Grouping</span>
          <select className="input" value={display.groupBy} onChange={(event) => store.setDisplay({ groupBy: event.target.value as GroupBy })}>
            {GROUPS.filter((entry) => layout !== 'board' || entry.id !== 'none').map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="display-row">
          <span>Ordering</span>
          <select className="input" value={display.orderBy} onChange={(event) => store.setDisplay({ orderBy: event.target.value as OrderBy })}>
            {ORDERS.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <div className="menu-divider" />
        {showsClosed && flag('Show closed issues', 'Done and cancelled ones', display.showClosed, (showClosed) => store.setDisplay({ showClosed }))}
        {flag('Show sub-issues', 'As rows of their own', display.showSubIssues, (showSubIssues) => store.setDisplay({ showSubIssues }))}
        {flag('Show empty groups', 'So there is somewhere to drop an issue', display.showEmpty, (showEmpty) => store.setDisplay({ showEmpty }))}
        <div className="menu-divider" />
        <div className="display-heading">Show on each issue</div>
        <div className="display-props">
          {PROPS.map((prop) => {
            const on = display.props.includes(prop.id)
            return (
              <button
                key={prop.id}
                className={`chip-btn ${on ? 'on' : ''}`}
                aria-pressed={on}
                onClick={() => store.setDisplay({ props: on ? display.props.filter((other) => other !== prop.id) : PROPS.map((entry) => entry.id).filter((id) => id === prop.id || display.props.includes(id)) })}
              >
                {prop.label}
              </button>
            )
          })}
        </div>
        <div className="menu-divider" />
        <button className="btn btn-ghost btn-sm display-reset" onClick={() => store.setDisplay(DEFAULT_DISPLAY)}>
          Reset to the defaults
        </button>
      </div>
    </div>
  )
}
