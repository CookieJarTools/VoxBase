import { call, messageOf } from '../../../lib/backend'
import { toast } from '../../../shell/store'

/**
 * Preferences the Code module shares with the standalone Whisk editor. They live in `~/.whisk/settings.json`,
 * one entry per key of Whisk's local storage (`whisk.settings`, `whisk.recent`, …) holding the JSON Whisk
 * keeps there, so both apps can read and write the same file. A copy in local storage lets the editor start
 * with the right settings before the file has been read.
 */

type Values = Record<string, unknown>

interface Snapshot {
  modified: number | null
  values: Values
  broken: boolean
}

const CACHE_KEY = 'voxbase.editor.shared'
export const SETTINGS_FILE = '~/.whisk/settings.json'

/** What the module kept in local storage before the file existed, moved over once. */
const LEGACY: Record<string, string> = {
  'whisk.settings': 'voxbase.editor.settings',
  'whisk.recent': 'voxbase.editor.recent',
  'whisk.showHidden': 'voxbase.editor.showHidden'
}

function readCache(): Values {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}') as Values
  } catch {
    return {}
  }
}

function writeCache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(values))
  } catch {
    // Only the head start at the next launch is lost.
  }
}

let values: Values = readCache()
let stamp: number | null = null
let pending: Values = {}
let timer: ReturnType<typeof setTimeout> | null = null
let warned = false
const listeners = new Set<() => void>()

export function getShared<T>(key: string, fallback: T): T {
  return key in values ? (values[key] as T) : fallback
}

/** Changes one key, here at once and in the file a moment later. */
export function setShared(key: string, value: unknown) {
  values = { ...values, [key]: value }
  pending[key] = value ?? null
  writeCache()
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void flushShared(), 250)
}

export async function flushShared() {
  if (timer) clearTimeout(timer)
  timer = null
  const patch = pending
  pending = {}
  if (Object.keys(patch).length === 0) return
  try {
    stamp = (await call<Snapshot>('editor.settingsWrite', { values: patch })).modified
  } catch (error) {
    if (!warned) toast('error', messageOf(error))
    warned = true
  }
}

/** Runs `handler` whenever the file brought in values that weren't set here. */
export function onShared(handler: () => void): () => void {
  listeners.add(handler)
  return () => listeners.delete(handler)
}

function legacy(key: string): unknown {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : undefined
  } catch {
    return undefined
  }
}

/** Reads the file, which the back end starts from Whisk's own storage the first time. */
export async function loadShared() {
  let snapshot: Snapshot
  try {
    snapshot = await call<Snapshot>('editor.settingsRead')
  } catch {
    return
  }
  stamp = snapshot.modified
  // A file that can't be read leaves what is in memory alone.
  if (snapshot.broken) return
  values = { ...snapshot.values, ...pending }
  for (const [key, old] of Object.entries(LEGACY)) {
    const saved = key in values ? undefined : legacy(old)
    if (saved !== undefined) setShared(key, saved)
  }
  writeCache()
  listeners.forEach((listener) => listener())
}

/** Reads the file again when Whisk, or an editor, has changed it since. */
export async function refreshShared() {
  const now = await call<number | null>('editor.settingsStamp').catch(() => stamp)
  if (now !== stamp) await loadShared()
}

let installed = false

/** Loads the file and keeps up with it: checked whenever the window gets focus back. */
export function installSharedSettings() {
  if (installed) return
  installed = true
  void loadShared()
  window.addEventListener('focus', () => void refreshShared())
}
