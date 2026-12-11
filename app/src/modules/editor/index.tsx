import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import '@xterm/xterm/css/xterm.css'
import './editor.css'
import type { IconName } from '../../shell/Icon'
import { actionsFor, registerAction, registerLinkKind } from '../../shell/links'
import type { ModuleDef, PaletteCommand } from '../../shell/modules'
import { useShell } from '../../shell/store'
import { EditorArea } from './components/EditorArea'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Explorer } from './components/Explorer'
import { SearchEverywhere } from './components/SearchEverywhere'
import { SettingsDialog } from './components/Settings'
import { StatusBar } from './components/StatusBar'
import { UsagesPopup } from './components/UsagesPopup'
import { Welcome } from './components/Welcome'
import { switchProject } from './components/ProjectSwitcher'
import { installAutoSave, openFolderSafely } from './editor/autoSave'
import { installSessionSaving, restoreSession } from './editor/session'
import { allViews, getView } from './editor/views'
import { onFileSaved } from './editor/actions'
import { NewProjectWizard } from './components/NewProjectWizard'
import './components/panelViews'
import { installBreakpoints } from './debug/breakpoints'
import { installDebug } from './debug/session'
import { installGit } from './git/store'
import { installOpenArgs } from './lib/openArgs'
import { isProjectConfig, loadProjectLint } from './lint/project'
import claudePlugin from './plugins/claude'
import { loadPlugins } from './plugins/host'
import { installRun } from './run/store'
import { installSharedSettings, refreshShared } from './store/shared'
import { testsPlugin } from './tests/plugin'
import { installTests } from './tests/runner'
import { installUnity } from './unity/unity'
import { allActions, installKeymap, shortcutLabel } from './keymap/keymap'
import { startEvents } from './lib/events'
import { baseName, samePath } from './lib/paths'
import { stopAllServers } from './lsp/servers'
import { useStore } from './store/store'

/**
 * The Code module: Whisk's editor inside VoxBase. The file tree is the module's `Nav`; the tabs, the editors,
 * the bottom panel (terminal, run output, tests, debugger) and the status bar are its `View`. Preferences are
 * shared with the standalone Whisk through `~/.whisk` (store/shared.ts). Whisk's Commit view is the Git
 * module's job here, and its compact mode and updater belong to the shell.
 */

let installed = false

/** Starts what runs for as long as VoxBase is open: back-end events, shortcuts, session saving and auto save. */
function install() {
  if (installed) return
  installed = true
  startEvents()
  installSharedSettings()
  installKeymap()
  onFileSaved((path) => isProjectConfig(path) && void loadProjectLint(useStore.getState().root))
  installSessionSaving()
  installAutoSave()
  installGit()
  installRun()
  installTests()
  installBreakpoints()
  installDebug()
  void loadPlugins([claudePlugin, testsPlugin])
  installUnity()
  installOpenArgs()
}

function View() {
  const root = useStore((s) => s.root)
  const front = useShell((s) => s.module === 'editor')

  useEffect(install, [])

  // Language servers belong to a folder; switching folders restarts them.
  useEffect(() => {
    void loadProjectLint(root)
    if (root && useStore.getState().tabs.length === 0) void restoreSession(root)
    return () => void stopAllServers()
  }, [root])

  // Coming back from another module: the editors were hidden, so they measure themselves again.
  useEffect(() => {
    if (!front) return
    void refreshShared()
    allViews().forEach((view) => view.requestMeasure())
    getView(useStore.getState().active)?.focus()
  }, [front])

  return (
    <div className="ed-root ed-view">
      <ErrorBoundary scope="editor" title="The editor hit a problem">
        {root ? <EditorArea /> : <Welcome />}
        <StatusBar />
      </ErrorBoundary>
      {front &&
        createPortal(
          <div className="ed-root ed-overlays">
            <SearchEverywhere />
            <UsagesPopup />
            <SettingsDialog />
            <NewProjectWizard />
          </div>,
          document.body
        )}
    </div>
  )
}

const CATEGORY_ICONS: Record<string, IconName> = {
  General: 'code',
  Layout: 'sidebar',
  Search: 'search',
  Navigation: 'arrowRight',
  Editing: 'edit',
  Run: 'play',
  Debug: 'bug',
  Git: 'branch',
  Plugins: 'plug'
}

/** Actions worth offering from another module; running one brings the editor to the front first. */
const FROM_ELSEWHERE = new Set(['app.openFolder', 'app.switchProject', 'search.everywhere', 'search.text', 'nav.file', 'view.newTerminal', 'app.settings', 'app.newProject'])

function commands(): PaletteCommand[] {
  const shell = useShell.getState()
  const front = shell.module === 'editor'
  const { root, active, recent, projects } = useStore.getState()
  const hasEditor = !!getView(active)
  const needsFolder = /^(search|nav|explorer|view|diff|edit|run|debug|git)\./

  const actions = allActions()
    .filter((action) => (front ? true : FROM_ELSEWHERE.has(action.id)))
    .filter((action) => (action.editor ? hasEditor : root || !needsFolder.test(action.id)))
    .map(
      (action): PaletteCommand => ({
        label: front ? action.title : `Code: ${action.title}`,
        hint: shortcutLabel(action.id) || undefined,
        icon: CATEGORY_ICONS[action.category] ?? 'code',
        run: () => {
          if (!front) shell.setModule('editor')
          action.run()
        }
      })
    )
  // Each project in the switcher, then recent folders (shared with Whisk) that aren't projects.
  const others = projects.filter((path) => !root || !samePath(path, root))
  const switches = others.map(
    (path): PaletteCommand => ({
      label: `${front ? '' : 'Code: '}Switch to ${baseName(path)}`,
      hint: path,
      icon: 'folder',
      run: () => void switchProject(path)
    })
  )
  const folders = recent
    .filter((path) => (!root || !samePath(path, root)) && !projects.some((p) => samePath(p, path)))
    .map(
      (path): PaletteCommand => ({
        label: `${front ? 'Open' : 'Code: Open'} ${baseName(path)}`,
        hint: path,
        icon: 'folder',
        run: () => {
          shell.setModule('editor')
          void openFolderSafely(path)
        }
      })
    )
  // What the other modules can do with the open folder, such as showing it in Git.
  const elsewhere = root
    ? actionsFor(`folder:${root}`).flatMap((action): PaletteCommand[] => (action === 'divider' ? [] : [{ label: `${front ? '' : 'Code: '}${action.label} (${baseName(root)})`, icon: action.icon ?? 'arrowRight', run: action.run }]))
    : []
  return [...switches, ...actions, ...elsewhere, ...folders]
}

/** `file:/path/to/file.rs` or `file:/path/to/file.rs:40`. A Windows drive letter's colon is not a line number. */
function splitFile(id: string): [path: string, line: number | null] {
  const match = /^(.*):(\d+)$/.exec(id)
  return match ? [match[1], Number(match[2])] : [id, null]
}

registerLinkKind({
  kind: 'file',
  label: 'Files',
  icon: 'file',
  describe: async (id) => {
    const [path, line] = splitFile(id)
    return { ref: `file:${id}`, title: baseName(path) + (line ? `:${line}` : ''), hint: path, icon: 'file' }
  },
  open: async (id) => {
    const [path] = splitFile(id)
    if (!(await useStore.getState().openFile(path))) throw new Error(`${path} couldn't be opened`)
  },
  // Files that are open, so the one being worked on can be linked to an issue or a note.
  search: async (query) =>
    useStore
      .getState()
      .tabs.filter((tab) => !tab.diff && tab.path.toLowerCase().includes(query.toLowerCase()))
      .slice(0, 10)
      .map((tab) => ({ ref: `file:${tab.path}`, title: baseName(tab.path), hint: tab.path, icon: 'file' as const }))
})

registerAction(['file'], { label: 'Open in Code', icon: 'code', run: async (id) => void (await import('../../shell/links')).openRef(`file:${id}`) })

registerAction(['repo', 'project', 'folder'], {
  label: 'Open in Code',
  icon: 'code',
  run: async (id) => {
    useShell.getState().setModule('editor')
    await openFolderSafely(id)
  }
})

const module: ModuleDef = {
  id: 'editor',
  label: 'Code',
  icon: 'code',
  View,
  Nav: Explorer,
  commands
}

export default module
