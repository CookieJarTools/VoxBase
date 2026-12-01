import { useEffect, useState, type ReactNode } from 'react'
import { Icon } from '../../../shell/Icon'
import { FONT_SIZES, useSettings } from '../store/settings'
import { useStore } from '../store/store'
import { ide, openPluginsFolder, setUserPluginsEnabled, usePlugins } from '../plugins/host'
import { SETTINGS_FILE } from '../store/shared'
import { DebuggerSettings } from './DebuggerSettings'
import { KeymapSettings } from './KeymapSettings'
import { LanguageServers } from './LanguageServers'
import { LinterSettings } from './LinterSettings'
import { UnitySettings } from './UnityPanels'

type Section = 'editor' | 'keymap' | 'linter' | 'claude' | 'languages' | 'debuggers' | 'unity' | 'plugins'

const SECTIONS: { id: Section; label: string }[] = [
  { id: 'editor', label: 'Editor' },
  { id: 'keymap', label: 'Keymap' },
  { id: 'linter', label: 'Linter' },
  { id: 'claude', label: 'Claude' },
  { id: 'languages', label: 'Language servers' },
  { id: 'debuggers', label: 'Debuggers' },
  { id: 'unity', label: 'Unity' },
  { id: 'plugins', label: 'Plugins' }
]

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="ed-set-row">
      <div className="ed-set-text">
        <div className="ed-set-title">{title}</div>
        {hint && <div className="ed-set-hint">{hint}</div>}
      </div>
      <div className="ed-set-control">{children}</div>
    </div>
  )
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return <button className={`switch${on ? ' on' : ''}`} role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />
}

function Editor() {
  const s = useSettings()
  const showHidden = useStore((st) => st.showHidden)
  const setShowHidden = useStore((st) => st.setShowHidden)
  const clamp = (v: number) => Math.min(FONT_SIZES.max, Math.max(FONT_SIZES.min, v))
  const toggle = (title: string, hint: string, key: 'wordWrap' | 'scopeRails' | 'codeLens' | 'stickyHeader' | 'formatOnSave' | 'reopenFiles' | 'autoSaveOnBlur') => (
    <Row title={title} hint={hint}>
      <Toggle label={title} on={s[key]} onChange={(v) => s.set({ [key]: v })} />
    </Row>
  )
  return (
    <>
      <Row title="Font size" hint="Editor text, in px">
        <div className="ed-stepper">
          <button aria-label="Smaller font" onClick={() => s.set({ editorFontSize: clamp(s.editorFontSize - FONT_SIZES.step) })}>
            −
          </button>
          <span>{s.editorFontSize}</span>
          <button aria-label="Bigger font" onClick={() => s.set({ editorFontSize: clamp(s.editorFontSize + FONT_SIZES.step) })}>
            +
          </button>
        </div>
      </Row>
      {toggle('Word wrap', 'Markdown always wraps', 'wordWrap')}
      {toggle('Scope rails', 'Lanes down the left of each block, lit around the cursor', 'scopeRails')}
      {toggle('Actions above declarations', 'A quiet row above classes and methods: “Run test”, “Ask Claude”, and whatever plugins add', 'codeLens')}
      {toggle('Pin the current class and method', 'Their headers stay at the top of the editor while you scroll through them', 'stickyHeader')}
      {toggle('Reformat on save', 'Ctrl+S tidies the file with its language server first. Auto save leaves it alone.', 'formatOnSave')}
      {toggle('Reopen files from last time', 'Each folder remembers its open tabs and where the cursor was', 'reopenFiles')}
      {toggle('Save when VoxBase loses focus', 'Saves unsaved files when you switch to another app, as Rider does', 'autoSaveOnBlur')}
      <Row title="Save after a pause" hint={`Saves unsaved files after ${s.autoSaveIdleSeconds} seconds without typing`}>
        <div className="ed-server-controls">
          {s.autoSaveIdle && (
            <div className="ed-stepper">
              <button aria-label="Wait less" onClick={() => s.set({ autoSaveIdleSeconds: Math.max(1, s.autoSaveIdleSeconds - 5) })}>
                −
              </button>
              <span>{s.autoSaveIdleSeconds}s</span>
              <button aria-label="Wait longer" onClick={() => s.set({ autoSaveIdleSeconds: Math.min(300, s.autoSaveIdleSeconds + 5) })}>
                +
              </button>
            </div>
          )}
          <Toggle label="Save after a pause" on={s.autoSaveIdle} onChange={(v) => s.set({ autoSaveIdle: v })} />
        </div>
      </Row>
      <Row title="Show hidden files" hint="Unity .meta files, .csproj/.sln and logs, in the file tree and in searches">
        <Toggle label="Show hidden files" on={showHidden} onChange={setShowHidden} />
      </Row>
    </>
  )
}

function Claude() {
  const [target, setTarget] = useState(() => ide.settings.get<'desktop' | 'code'>('claude.target', 'desktop'))
  const choose = (t: 'desktop' | 'code') => {
    ide.settings.set('claude.target', t)
    setTarget(t)
  }
  return (
    <Row title="Send code to" hint="Where “Ask Claude” goes. Claude Code needs the `claude` command on PATH.">
      <div className="segmented">
        <button className={target === 'desktop' ? 'on' : ''} onClick={() => choose('desktop')}>
          Desktop app
        </button>
        <button className={target === 'code' ? 'on' : ''} onClick={() => choose('code')}>
          Claude Code
        </button>
      </div>
    </Row>
  )
}

function Plugins() {
  const plugins = usePlugins((s) => s.loaded)
  const userEnabled = usePlugins((s) => s.userEnabled)
  return (
    <>
      <Row
        title="Run plugins from the plugins folder"
        hint="Each plugin is JavaScript that runs as part of the editor: it can read and change your files and start programs, as the editor can. Turn this on only for plugins you wrote or trust. Off by default; turning it off takes effect when VoxBase restarts."
      >
        <Toggle label="Run plugins from the plugins folder" on={userEnabled} onChange={(on) => void setUserPluginsEnabled(on)} />
      </Row>
      {plugins.map((p) => (
        <Row key={p.id} title={p.name} hint={p.source === 'built-in' ? 'Built in' : 'From your plugins folder'}>
          <span className="ed-set-badge ok">Loaded</span>
        </Row>
      ))}
      <Row title="Plugins folder" hint="~/.whisk/plugins/<name>/plugin.js, the same folder Whisk loads from">
        <button className="btn" onClick={() => void openPluginsFolder().catch((e) => useStore.getState().toast(e, 'error'))}>
          Open folder
        </button>
      </Row>
    </>
  )
}

const BODIES: Record<Section, () => ReactNode> = {
  editor: Editor,
  keymap: KeymapSettings,
  linter: LinterSettings,
  claude: Claude,
  languages: LanguageServers,
  debuggers: DebuggerSettings,
  unity: UnitySettings,
  plugins: Plugins
}

export function SettingsDialog() {
  const open = useStore((s) => s.settingsOpen)
  const setOpen = useStore((s) => s.setSettingsOpen)
  const requested = useStore((s) => s.settingsSection)
  const [section, setSection] = useState<Section>('editor')

  useEffect(() => {
    if (open && requested && SECTIONS.some((s) => s.id === requested)) setSection(requested as Section)
  }, [open, requested])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])

  if (!open) return null
  const Body = BODIES[section]
  return (
    <div className="ed-backdrop ed-settings-backdrop" onMouseDown={() => setOpen(false)}>
      <div className="ed-settings" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Editor settings">
        <nav className="ed-settings-nav">
          <div className="ed-settings-heading">Editor settings</div>
          {SECTIONS.map((s) => (
            <button key={s.id} className={`ed-settings-tab${section === s.id ? ' active' : ''}`} onClick={() => setSection(s.id)}>
              {s.label}
            </button>
          ))}
          <p className="ed-settings-file">Kept in {SETTINGS_FILE}, shared with Whisk once Whisk reads that file.</p>
        </nav>
        <section className="ed-settings-body">
          <div className="ed-settings-body-head">
            <span>{SECTIONS.find((s) => s.id === section)!.label}</span>
            <button className="icon-btn" title="Close (Esc)" onClick={() => setOpen(false)}>
              <Icon name="close" size={13} />
            </button>
          </div>
          <Body />
        </section>
      </div>
    </div>
  )
}
