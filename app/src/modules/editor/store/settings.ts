import { create } from 'zustand'
import type { CustomDebugger } from '../debug/adapters'
import type { LintOverrides } from '../lint/config'
import { getShared, onShared, setShared } from './shared'
import type { PresetId } from '../keymap/presets'
import type { CustomServer } from '../lsp/catalogue'

/**
 * The editor's preferences. They are the `whisk.settings` entry of the settings file shared with Whisk
 * (store/shared.ts), in Whisk's own shape; fields only Whisk uses are kept as they are.
 */
export interface Settings {
  editorFontSize: number
  wordWrap: boolean
  scopeRails: boolean
  /** The action row above declarations ("Run test", "Ask Claude"). */
  codeLens: boolean
  keymapPreset: PresetId
  /** Per preset: action id → its bindings, for actions the user has changed. */
  keyOverrides: Partial<Record<PresetId, Record<string, string[]>>>
  /** Language servers the user added themselves. */
  customServers: CustomServer[]
  /** Changes to the built-in lint rules, and the user's own; anything unset keeps the rule's default. */
  lint: LintOverrides
  /** Reopen each project's tabs from last time. */
  reopenFiles: boolean
  /** Save unsaved files when VoxBase loses focus, like Rider. */
  autoSaveOnBlur: boolean
  /** Save unsaved files after this many idle seconds, like Rider. */
  autoSaveIdle: boolean
  autoSaveIdleSeconds: number
  formatOnSave: boolean
  stickyHeader: boolean
  customDebuggers: CustomDebugger[]
}

interface SettingsStore extends Settings {
  set(patch: Partial<Settings>): void
}

const KEY = 'whisk.settings'

export const DEFAULT_SETTINGS: Settings = {
  editorFontSize: 12.5,
  wordWrap: false,
  scopeRails: true,
  codeLens: true,
  keymapPreset: 'voxbase',
  keyOverrides: {},
  customServers: [],
  lint: {},
  reopenFiles: true,
  autoSaveOnBlur: true,
  autoSaveIdle: true,
  autoSaveIdleSeconds: 15,
  formatOnSave: false,
  stickyHeader: true,
  customDebuggers: []
}

export const FONT_SIZES = { min: 10, max: 20, step: 0.5 }

/** Whisk calls its own preset `whisk`; here the same keys, less the shell's, are the `voxbase` preset. */
const fromWhisk = (preset: string): string => (preset === 'whisk' ? 'voxbase' : preset)
const toWhisk = (preset: string): string => (preset === 'voxbase' ? 'whisk' : preset)

const renameKeys = <T,>(record: Record<string, T> | undefined, rename: (key: string) => string): Record<string, T> =>
  Object.fromEntries(Object.entries(record ?? {}).map(([key, value]) => [rename(key), value]))

/** Keymap presets a saved setting may name; anything else falls back to the default. */
const KNOWN_PRESETS: PresetId[] = ['voxbase', 'rider', 'vscode', 'visualstudio']

function load(): Settings {
  const raw = getShared<Record<string, unknown>>(KEY, {})
  const saved = { ...DEFAULT_SETTINGS } as Record<string, unknown>
  for (const key of Object.keys(DEFAULT_SETTINGS)) if (raw && raw[key] !== undefined && raw[key] !== null) saved[key] = raw[key]
  const settings = saved as unknown as Settings
  settings.keymapPreset = fromWhisk(String(settings.keymapPreset)) as PresetId
  if (!KNOWN_PRESETS.includes(settings.keymapPreset)) settings.keymapPreset = DEFAULT_SETTINGS.keymapPreset
  settings.keyOverrides = renameKeys(settings.keyOverrides as Record<string, Record<string, string[]>>, fromWhisk)
  return settings
}

/** Saves in Whisk's shape, over what is there, so the settings only Whisk has (its compact mode, its updates) stay. */
function save(settings: Settings) {
  setShared(KEY, {
    ...getShared<Record<string, unknown>>(KEY, {}),
    ...settings,
    keymapPreset: toWhisk(settings.keymapPreset),
    keyOverrides: renameKeys(settings.keyOverrides as Record<string, Record<string, string[]>>, toWhisk)
  })
}

function pick(store: SettingsStore): Settings {
  const settings = {} as Record<string, unknown>
  for (const key of Object.keys(DEFAULT_SETTINGS)) settings[key] = store[key as keyof Settings]
  return settings as unknown as Settings
}

export const useSettings = create<SettingsStore>((set, get) => ({
  ...load(),
  set(patch) {
    set(patch)
    save(pick(get()))
  }
}))

// Whisk, or an editor, changed the file: the new values take over.
onShared(() => useSettings.setState(load()))
