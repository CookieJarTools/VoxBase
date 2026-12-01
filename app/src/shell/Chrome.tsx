import { useEffect, useRef, useState } from 'react'
import { appWindow, inTauri } from '../lib/backend'
import { MODULES } from '../modules'
import { useApp } from './app'
import { Icon, Logo } from './Icon'
import { useModules, type ModuleEntry } from './modules'
import { useShell } from './store'

export function TitleBar() {
  const setPalette = useShell((s) => s.setPalette)
  const hidden = useShell((s) => s.sidebarHidden)
  const toggleSidebar = useShell((s) => s.toggleSidebar)
  return (
    <header className="titlebar" data-tauri-drag-region>
      <button className="icon-btn tb-toggle" title={hidden ? 'Keep the sidebar open (Ctrl Alt C)' : 'Hide the sidebar (Ctrl Alt C)'} aria-pressed={!hidden} onClick={toggleSidebar}>
        <Icon name="sidebar" size={15} />
      </button>
      <div className="brand" data-tauri-drag-region>
        <Logo size={20} />
        <span data-tauri-drag-region>VoxBase</span>
      </div>
      <button className="tb-search" onClick={() => setPalette(true)}>
        <Icon name="search" size={14} />
        Search or run a command
        <kbd>Ctrl K</kbd>
      </button>
      <div className="tb-spacer" data-tauri-drag-region />
      <button className="icon-btn tb-settings" title="VoxBase settings" onClick={() => useApp.getState().setSettingsOpen(true)}>
        <Icon name="settings" size={15} />
      </button>
      {inTauri && (
        <div className="tb-win">
          <button title="Minimise" onClick={appWindow.minimize}>
            <Icon name="winMin" size={13} />
          </button>
          <button title="Maximise" onClick={appWindow.toggleMaximize}>
            <Icon name="winMax" size={11} />
          </button>
          <button className="close" title="Close" onClick={appWindow.close}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}
    </header>
  )
}

export function Sidebar() {
  const active = useShell((s) => s.module)
  const hidden = useShell((s) => s.sidebarHidden)
  const Nav = useModules((s) => s.defs[active]?.Nav)
  const [peeking, setPeeking] = useState(false)
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined)

  const show = () => {
    clearTimeout(leaving.current)
    setPeeking(true)
  }
  // A short wait before sliding away, so brushing past the edge doesn't snatch the sidebar back. It also
  // stays while one of its own menus or dialogs is open, or while the keyboard is moving through it.
  const leave = () => {
    clearTimeout(leaving.current)
    leaving.current = setTimeout(function hide() {
      const shell = useShell.getState()
      // A click leaves focus on what was clicked, which is no reason to stay; tabbing through the sidebar is.
      const busy = shell.menu || shell.promptRequest || shell.confirmRequest || document.querySelector('.sidebar :focus-visible')
      if (busy) leaving.current = setTimeout(hide, 400)
      else setPeeking(false)
    }, 280)
  }
  useEffect(() => () => clearTimeout(leaving.current), [])
  useEffect(() => {
    if (!hidden) setPeeking(false)
  }, [hidden])

  return (
    <>
      {hidden && <div className="sidebar-edge" onMouseEnter={show} aria-hidden />}
      <nav className={`sidebar ${hidden ? 'floating' : ''} ${hidden && peeking ? 'peeking' : ''}`} onMouseEnter={hidden ? show : undefined} onMouseLeave={hidden ? leave : undefined} onFocus={hidden ? show : undefined} onBlur={hidden ? leave : undefined}>
        <div className="module-nav">
          {MODULES.map((module, index) => (
            <ModuleItem key={module.id} module={module} index={index} active={module.id === active} />
          ))}
        </div>
        {Nav && (
          <div className="module-subnav">
            <Nav />
          </div>
        )}
      </nav>
    </>
  )
}

function ModuleItem({ module, index, active }: { module: ModuleEntry; index: number; active: boolean }) {
  const setModule = useShell((s) => s.setModule)
  const useBadge = useModules((s) => s.defs[module.id]?.useBadge)
  return (
    <button
      className={`nav-item ${active ? 'active' : ''}`}
      onClick={() => setModule(module.id)}
      title={`${module.label} (Ctrl ${index + 1})`}
      aria-current={active ? 'page' : undefined}
    >
      <Icon name={module.icon} size={16} />
      {module.label}
      {useBadge && <Badge useBadge={useBadge} />}
    </button>
  )
}

/** Its own component so that a module's hook runs under a stable parent. */
function Badge({ useBadge }: { useBadge: () => number }) {
  const count = useBadge()
  return <span className="nav-count">{count || ''}</span>
}
