import { Component, useEffect, type ReactNode } from 'react'
import { messageOf } from './lib/backend'
import { MODULES } from './modules'
import { startApp, useApp } from './shell/app'
import { Sidebar, TitleBar } from './shell/Chrome'
import { Icon } from './shell/Icon'
import { LinkPicker } from './shell/Linked'
import { useLinkPicker } from './shell/links'
import { useModules, type ModuleEntry } from './shell/modules'
import { Confirm, Menu, Prompt, Toasts } from './shell/Overlays'
import { Palette } from './shell/Palette'
import { Settings } from './shell/Settings'
import { useShell } from './shell/store'

/** True while typing somewhere, when single-key shortcuts must stay out of the way. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
}

export default function App() {
  const active = useShell((s) => s.module)
  const opened = useShell((s) => s.opened)
  const sidebarHidden = useShell((s) => s.sidebarHidden)

  useEffect(() => useModules.getState().ensure(active), [active])

  useEffect(() => {
    startApp()
    // The module in front loads first; the rest follow so their badges and palette entries are there.
    const later = setTimeout(() => MODULES.forEach((module) => useModules.getState().ensure(module.id)), 600)

    const onKey = (event: KeyboardEvent) => {
      const shell = useShell.getState()
      const ctrl = event.ctrlKey || event.metaKey
      if (ctrl && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        return shell.setPalette(!shell.palette)
      }
      if (ctrl && event.altKey && !event.shiftKey && event.key.toLowerCase() === 'c') {
        event.preventDefault()
        return shell.toggleSidebar()
      }
      const digit = Number(event.key)
      if (ctrl && !event.shiftKey && !event.altKey && digit >= 1 && digit <= MODULES.length) {
        event.preventDefault()
        return shell.setModule(MODULES[digit - 1].id)
      }
      // A dialog or the palette has the keyboard while it is open.
      if (shell.palette || shell.confirmRequest || shell.promptRequest || shell.menu || useLinkPicker.getState().from || useApp.getState().settingsOpen) return
      if (typing(event.target) && !ctrl && !event.altKey) return
      if (useModules.getState().defs[shell.module]?.onKey?.(event)) event.preventDefault()
    }
    // The page's own context menu has nothing useful in it, except in text fields.
    const onContextMenu = (event: MouseEvent) => {
      if (!typing(event.target)) event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('contextmenu', onContextMenu)
    return () => {
      clearTimeout(later)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('contextmenu', onContextMenu)
    }
  }, [])

  return (
    <div className="app">
      <TitleBar />
      <div className={`shell ${sidebarHidden ? 'sidebar-hidden' : ''}`}>
        <Sidebar />
        <main className="main">
          {MODULES.filter((module) => opened.includes(module.id)).map((module) => (
            <div key={module.id} className="module" hidden={module.id !== active}>
              <ModuleView module={module} />
            </div>
          ))}
        </main>
      </div>
      <Palette />
      <LinkPicker />
      <Settings />
      <Confirm />
      <Prompt />
      <Menu />
      <Toasts />
    </div>
  )
}

function ModuleView({ module }: { module: ModuleEntry }) {
  const View = useModules((s) => s.defs[module.id]?.View)
  const failed = useModules((s) => s.failed[module.id])
  // Asked for here as well as at startup, so a view with no code yet always goes and gets it.
  useEffect(() => {
    if (!View) useModules.getState().ensure(module.id)
  }, [View, module.id])
  if (failed) return <Broken module={module} reason={failed} />
  if (!View) return null
  return (
    <Guard module={module}>
      <View />
    </Guard>
  )
}

function Broken({ module, reason }: { module: ModuleEntry; reason: string }) {
  return (
    <div className="view">
      <div className="empty">
        <Icon className="empty-art" name="alert" size={30} strokeWidth={1.4} />
        <h2>{module.label} couldn't start</h2>
        <p>The rest of VoxBase is unaffected. Restart VoxBase to try again.</p>
        <p className="mono">{reason}</p>
      </div>
    </div>
  )
}

/** Keeps a crash inside one module from taking the window with it. */
class Guard extends Component<{ module: ModuleEntry; children: ReactNode }, { reason: string | null }> {
  state = { reason: null as string | null }

  static getDerivedStateFromError(error: unknown) {
    return { reason: messageOf(error) }
  }

  render() {
    return this.state.reason === null ? this.props.children : <Broken module={this.props.module} reason={this.state.reason} />
  }
}
