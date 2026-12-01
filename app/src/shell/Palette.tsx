import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { fuzzy } from '../lib/format'
import { MODULES } from '../modules'
import { appCommands } from './app'
import { Icon } from './Icon'
import { useModules, type PaletteCommand } from './modules'
import { useShell } from './store'

/** Ctrl+K: every module's actions in one list, the module in front first. */
export function Palette() {
  const open = useShell((s) => s.palette)
  const setPalette = useShell((s) => s.setPalette)
  const active = useShell((s) => s.module)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const commands = useMemo<PaletteCommand[]>(() => {
    if (!open) return []
    const shell = useShell.getState()
    const { defs } = useModules.getState()
    const front = MODULES.filter((module) => module.id === active)
    const rest = MODULES.filter((module) => module.id !== active)
    const own = [...front, ...rest].flatMap((module) => defs[module.id]?.commands?.() ?? [])
    const go = MODULES.map((module, index) => ({
      label: `Go to ${module.label}`,
      hint: `Ctrl ${index + 1}`,
      icon: module.icon,
      run: () => shell.setModule(module.id)
    }))
    const sidebar = { label: shell.sidebarHidden ? 'Keep the sidebar open' : 'Hide the sidebar', hint: 'Ctrl Alt C', icon: 'sidebar' as const, run: () => shell.toggleSidebar() }
    return [...own, ...go, sidebar, ...appCommands()]
  }, [open, active])

  const matches = useMemo(() => {
    if (!query.trim()) return commands
    return commands
      .map((command) => ({ command, score: fuzzy(query, command.label) }))
      .filter((match) => match.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((match) => match.command)
  }, [commands, query])

  useEffect(() => {
    if (open) {
      setQuery('')
      setAt(0)
    }
  }, [open])

  useEffect(() => setAt(0), [query])

  useEffect(() => {
    listRef.current?.querySelector('.palette-item.on')?.scrollIntoView({ block: 'nearest' })
  }, [at])

  if (!open) return null
  const run = (command: PaletteCommand | undefined) => {
    if (!command) return
    setPalette(false)
    command.run()
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') setAt((index) => Math.min(index + 1, matches.length - 1))
    else if (event.key === 'ArrowUp') setAt((index) => Math.max(index - 1, 0))
    else if (event.key === 'Enter') run(matches[at])
    else if (event.key === 'Escape') setPalette(false)
    else return
    event.preventDefault()
  }

  return (
    <div className="overlay top" onMouseDown={() => setPalette(false)}>
      <div className="dialog palette" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette">
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input autoFocus value={query} placeholder="Search or run a command" onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey} />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-list" ref={listRef}>
          {matches.length === 0 && <div className="palette-empty">Nothing matches “{query}”</div>}
          {matches.slice(0, 200).map((command, index) => (
            <button
              key={command.label + index}
              className={`palette-item ${index === at ? 'on' : ''}`}
              onMouseMove={() => setAt(index)}
              onClick={() => run(command)}
            >
              <Icon name={command.icon} size={15} />
              <span className="palette-label">{command.label}</span>
              {command.hint && <span className="hint">{command.hint}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
