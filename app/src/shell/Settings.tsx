import { useEffect, type ReactNode } from 'react'
import { useApp } from './app'
import { Icon } from './Icon'
import { useShell } from './store'

function Toggle({ on, disabled, title, text, onChange }: { on: boolean; disabled?: boolean; title: string; text: ReactNode; onChange(on: boolean): void }) {
  return (
    <button type="button" className="switch-row" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      <span className="text">
        {title}
        <small>{text}</small>
      </span>
      <span className={`switch ${on ? 'on' : ''}`} aria-hidden />
    </button>
  )
}

/** Settings for VoxBase as a whole. Each module keeps its own settings in its own screen. */
export function Settings() {
  const open = useApp((s) => s.settingsOpen)
  const prefs = useApp((s) => s.prefs)
  const available = useApp((s) => s.available)
  const sidebarHidden = useShell((s) => s.sidebarHidden)
  const close = () => useApp.getState().setSettingsOpen(false)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!open) return null
  const change = useApp.getState().change
  return (
    <div className="overlay" onMouseDown={close}>
      <div className="dialog app-settings" role="dialog" aria-label="VoxBase settings" onMouseDown={(event) => event.stopPropagation()}>
        <div className="dialog-head">
          <div className="dialog-title">VoxBase settings</div>
          <button className="icon-btn" title="Close (Esc)" onClick={close}>
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="dialog-body app-settings-body">
          <section className="app-settings-group">
            <h2>Window</h2>
            <Toggle
              on={sidebarHidden}
              title="Hide the sidebar"
              text={
                <>
                  It slides back in while the pointer is at the left edge. <kbd>Ctrl Alt C</kbd> switches this from anywhere.
                </>
              }
              onChange={() => useShell.getState().toggleSidebar()}
            />
          </section>
          <section className="app-settings-group">
            <h2>Running in the background</h2>
            <Toggle
              on={prefs.keepInTray}
              disabled={!available}
              title="Keep running in the tray when the window is closed"
              text="Mail keeps arriving and notifications keep showing. Use Quit VoxBase in the tray menu to stop it."
              onChange={(keepInTray) => void change({ keepInTray })}
            />
            <Toggle
              on={prefs.startAtSignIn}
              disabled={!available}
              title="Start when I sign in"
              text="VoxBase opens when you sign in to this computer."
              onChange={(startAtSignIn) => void change({ startAtSignIn })}
            />
            {!available && <p className="hint app-settings-note">These two need the VoxBase window. This page is open in a browser, which has no tray and can't start at sign-in.</p>}
          </section>
          <p className="hint app-settings-note">Mail, Git, Code and Voxear each have their own settings, in their own screens.</p>
        </div>
      </div>
    </div>
  )
}
