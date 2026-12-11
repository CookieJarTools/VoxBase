import { open } from '@tauri-apps/plugin-dialog'
import { inTauri } from '../../../lib/backend'
import { Icon } from '../../../shell/Icon'
import { fail, prompt } from '../../../shell/store'
import { openFolderSafely } from '../editor/autoSave'
import { shortcutLabel } from '../keymap/keymap'
import { ipc } from '../lib/ipc'
import { useSettings } from '../store/settings'
import { useStore } from '../store/store'
import { samePath } from '../lib/paths'
import { switchProject } from './ProjectSwitcher'

/** Asks which folder to open. The folder dialog only exists inside the window; a browser tab asks for the path. */
export async function pickFolder() {
  try {
    const picked = inTauri
      ? await open({ directory: true, multiple: false, title: 'Open folder' })
      : await prompt({ title: 'Open folder', label: 'Folder path', confirm: 'Open folder', placeholder: '/home/me/project' })
    const path = typeof picked === 'string' ? picked.trim() : ''
    if (!path) return
    if ((await ipc.pathState(path)) === 'missing') throw new Error(`${path} doesn't exist`)
    await openFolderSafely(path)
  } catch (error) {
    fail(error)
  }
}

const TIPS: [string, string][] = [
  ['search.everywhere', 'Search everywhere'],
  ['search.text', 'Find in files'],
  ['nav.file', 'Go to file'],
  ['app.actions', 'Find action'],
  ['nav.definition', 'Go to definition'],
  ['app.settings', 'Editor settings']
]

/** What the Code module shows before a folder is open. */
export function Welcome() {
  const projects = useStore((s) => s.projects)
  const recent = useStore((s) => s.recent).filter((path) => !projects.some((p) => samePath(p, path)))
  // Re-render when the keymap changes so the tips show the current shortcuts.
  useSettings((s) => s.keymapPreset + JSON.stringify(s.keyOverrides))
  return (
    <div className="ed-welcome">
      <div className="ed-welcome-inner">
        <h1>Code</h1>
        <p>Open a folder to read and edit its files, with search, language servers, a debugger and a terminal.</p>
        <div className="ed-welcome-actions">
          <button className="btn btn-primary" onClick={() => void pickFolder()}>
            <Icon name="folderOpen" size={14} /> Open folder…
          </button>
          <button className="btn" onClick={() => useStore.getState().setWizardOpen(true)}>
            <Icon name="plus" size={14} /> New project…
          </button>
        </div>
        {projects.length > 0 && (
          <div className="ed-welcome-list">
            <div className="ed-welcome-label">Projects</div>
            {projects.map((p) => (
              <button key={p} className="ed-welcome-recent" title={p} onClick={() => void switchProject(p)}>
                {p}
              </button>
            ))}
          </div>
        )}
        {recent.length > 0 && (
          <div className="ed-welcome-list">
            <div className="ed-welcome-label">Recent folders</div>
            {recent.map((p) => (
              <button key={p} className="ed-welcome-recent" title={p} onClick={() => void openFolderSafely(p)}>
                {p}
              </button>
            ))}
          </div>
        )}
        <div className="ed-keys">
          {TIPS.map(([id, label]) => {
            const key = shortcutLabel(id)
            return key ? (
              <span key={id} style={{ display: 'contents' }}>
                <span className="ed-kbd">{key}</span>
                <span>{label}</span>
              </span>
            ) : null
          })}
        </div>
      </div>
    </div>
  )
}
