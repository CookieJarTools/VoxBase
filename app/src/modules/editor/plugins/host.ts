import { create } from 'zustand'
import type { CommandDef, IdeApi, IdePlugin, PluginContext, SymbolAction } from './api'
import { gatherContext } from './context'
import { ipc } from '../lib/ipc'
import { joinPath } from '../lib/paths'
import { useStore } from '../store/store'
import { getShared, setShared } from '../store/shared'
import { allViews, getView } from '../editor/views'
import { scopeField, symbolForActions } from '../editor/scopes'
import { toSymbolInfo } from '../editor/symbolInfo'
import { refreshLenses } from '../editor/codeLens'

const actions: SymbolAction[] = []
const commands: CommandDef[] = []
export interface LoadedPlugin {
  id: string
  name: string
  source: 'built-in' | 'user'
}

/**
 * Plugins from the plugins folder run as part of the editor, with everything it may do, so they stay off
 * until the user turns them on. The choice is VoxBase's own and is not shared with Whisk.
 */
const USER_PLUGINS_KEY = 'voxbase.editor.userPlugins'

function userPluginsAllowed(): boolean {
  try {
    return localStorage.getItem(USER_PLUGINS_KEY) === '1'
  } catch {
    return false
  }
}

/** Kept in a store so Settings updates when plugins finish loading. */
export const usePlugins = create<{ loaded: LoadedPlugin[]; userEnabled: boolean }>(() => ({ loaded: [], userEnabled: userPluginsAllowed() }))

export const getSymbolActions = (): readonly SymbolAction[] => actions
export const getCommands = (): readonly CommandDef[] => commands
export const getLoadedPlugins = () => usePlugins.getState().loaded

function refreshAllLenses() {
  for (const view of allViews()) view.dispatch({ effects: refreshLenses.of(null) })
}

export const ide: IdeApi = {
  workspace: {
    root: () => useStore.getState().root,
    readFile: (path) => {
      const view = getView(path)
      return view ? Promise.resolve(view.state.doc.toString()) : ipc.readText(path)
    },
    findTypes: async (names) => {
      const root = useStore.getState().root
      return root ? ipc.findTypeDefinitions(root, names, ['cs', 'ts', 'tsx', 'js', 'java', 'rs']) : []
    }
  },
  editor: {
    activePath: () => useStore.getState().active,
    selectedText: () => {
      const view = getView(useStore.getState().active)
      if (!view) return ''
      const { from, to } = view.state.selection.main
      return view.state.sliceDoc(from, to)
    },
    symbolAtCursor: () => {
      const path = useStore.getState().active
      const view = getView(path)
      if (!view || !path) return null
      const scope = view.state.field(scopeField, false)
      const symbol = scope && symbolForActions(scope.symbols, view.state.selection.main.head)
      return symbol ? toSymbolInfo(view.state, path, symbol) : null
    }
  },
  context: { forSymbol: gatherContext },
  ui: {
    toast: (message, kind) => useStore.getState().toast(message, kind),
    copy: (text) => navigator.clipboard.writeText(text)
  },
  shell: {
    openUrl: (url) => ipc.openExternal(url),
    which: (program) => ipc.which(program),
    runInTerminal: (cwd, args) => ipc.openInTerminal(cwd, args),
    writeTemp: (name, content) => ipc.writeTemp(name, content)
  },
  // Plugin settings are shared with Whisk: `whisk.setting.<key>` in ~/.whisk/settings.json.
  settings: {
    get: <T,>(key: string, fallback: T): T => getShared<T>(`whisk.setting.${key}`, fallback),
    set: <T,>(key: string, value: T) => setShared(`whisk.setting.${key}`, value)
  }
}

function contextFor(pluginId: string): PluginContext {
  return {
    ...ide,
    registerSymbolAction(action) {
      actions.push({ ...action, id: `${pluginId}.${action.id}` })
      refreshAllLenses()
    },
    registerCommand(command) {
      commands.push({ ...command, id: `${pluginId}.${command.id}` })
    }
  }
}

async function activate(plugin: IdePlugin, source: 'built-in' | 'user') {
  try {
    await plugin.activate(contextFor(plugin.id))
    usePlugins.setState((s) => ({ loaded: [...s.loaded, { id: plugin.id, name: plugin.name, source }] }))
  } catch (e) {
    useStore.getState().toast(`Plugin ${plugin.name} failed to start: ${e}`, 'error')
  }
}

/** User plugins: `~/.whisk/plugins/<folder>/plugin.js`, an ES module whose default export is an IdePlugin. */
async function loadUserPlugins() {
  const dir = await ipc.pluginsDir()
  const entries = await ipc.listDir(dir)
  for (const entry of entries.filter((e) => e.isDir)) {
    const file = joinPath(entry.path, 'plugin.js')
    try {
      const code = await ipc.readText(file)
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
      const mod = await import(/* @vite-ignore */ url)
      URL.revokeObjectURL(url)
      const plugin = mod.default as IdePlugin
      if (plugin?.id && typeof plugin.activate === 'function') await activate(plugin, 'user')
    } catch (e) {
      console.warn(`Skipping plugin in ${entry.path}:`, e)
    }
  }
}

let started = false
let userLoaded = false

async function loadUserPluginsOnce() {
  if (userLoaded || !usePlugins.getState().userEnabled) return
  userLoaded = true
  await loadUserPlugins().catch((e) => console.warn('User plugins not loaded:', e))
}

export async function loadPlugins(builtIns: IdePlugin[]) {
  if (started) return
  started = true
  for (const plugin of builtIns) await activate(plugin, 'built-in')
  await loadUserPluginsOnce()
}

/** Turning them on loads them now; one that is already running stays until VoxBase restarts. */
export async function setUserPluginsEnabled(on: boolean) {
  try {
    localStorage.setItem(USER_PLUGINS_KEY, on ? '1' : '0')
  } catch {
    // The choice lasts until VoxBase closes.
  }
  usePlugins.setState({ userEnabled: on })
  if (on) await loadUserPluginsOnce()
}

export async function openPluginsFolder() {
  const dir = await ipc.pluginsDir()
  await ipc.openPath(dir)
}
