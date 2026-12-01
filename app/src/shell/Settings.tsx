import { useEffect, type ReactNode } from 'react'
import { bytes } from '../lib/format'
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
          {available && <Updates />}
          <p className="hint app-settings-note">Mail, Git, Code and Voxear each have their own settings, in their own screens.</p>
        </div>
      </div>
    </div>
  )
}

function Updates() {
  const prefs = useApp((s) => s.prefs)
  const update = useApp((s) => s.update)
  const app = useApp.getState()
  const busy = update.step === 'checking' || update.step === 'installing'
  return (
    <section className="app-settings-group">
      <h2>Updates</h2>
      <div className="app-update">
        <span className="text" aria-live="polite">
          VoxBase {prefs.version}
          <small>
            {prefs.cannotUpdate ??
              (update.step === 'checking'
                ? 'Looking for a newer version…'
                : update.step === 'current'
                  ? 'This is the newest version.'
                  : update.step === 'found'
                    ? `Version ${update.version} is out.`
                    : update.step === 'installing'
                      ? `Downloading ${update.version}: ${bytes(update.downloaded)}${update.total ? ` of ${bytes(update.total)}` : ''}. VoxBase restarts when it is done.`
                      : 'Updates come from VoxBase\u2019s releases on GitHub and are checked against its signing key.')}
          </small>
        </span>
        {!prefs.cannotUpdate &&
          (update.step === 'found' ? (
            <button className="btn btn-sm btn-primary" onClick={() => void app.installUpdate()}>
              Update and restart
            </button>
          ) : (
            <button className="btn btn-sm" disabled={busy} onClick={() => void app.checkForUpdate()}>
              Check for updates
            </button>
          ))}
      </div>
      {update.step === 'found' && update.notes && <p className="hint app-settings-note app-update-notes">{update.notes}</p>}
      {!prefs.cannotUpdate && (
        <Toggle on={prefs.checkForUpdates} title="Check when VoxBase starts" text="Tells you when a newer version is out. Nothing is installed until you say so." onChange={(checkForUpdates) => void app.change({ checkForUpdates })} />
      )}
    </section>
  )
}
