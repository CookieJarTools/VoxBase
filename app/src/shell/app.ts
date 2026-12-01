import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { inTauri, listen } from '../lib/backend'
import { openRef } from './links'
import type { PaletteCommand } from './modules'
import { fail } from './store'

/** Settings that belong to VoxBase as an app rather than to one module. They only exist inside the window. */
export interface AppPrefs {
  /** Closing the window hides it and leaves VoxBase running in the tray. */
  keepInTray: boolean
  startAtSignIn: boolean
}

interface AppState {
  prefs: AppPrefs
  /** False in a browser tab, where there is no tray and nothing to start at sign-in. */
  available: boolean
  settingsOpen: boolean
  setSettingsOpen(open: boolean): void
  change(patch: Partial<AppPrefs>): Promise<void>
}

export const useApp = create<AppState>((set, get) => ({
  prefs: { keepInTray: false, startAtSignIn: false },
  available: inTauri,
  settingsOpen: false,
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  change: async (patch) => {
    const before = get().prefs
    // Show the switch moving at once; put it back if the system refuses.
    set({ prefs: { ...before, ...patch } })
    try {
      set({ prefs: await invoke<AppPrefs>('app_set_prefs', { prefs: { ...before, ...patch } }) })
    } catch (error) {
      set({ prefs: before })
      fail(error)
    }
  }
}))

/** Run once as the window starts. */
export function startApp() {
  if (!inTauri) return
  void invoke<AppPrefs>('app_prefs')
    .then((prefs) => useApp.setState({ prefs }))
    .catch(() => {})
  // A link VoxBase was started with, or was handed by a second launch: `mailto:` opens a new message.
  void invoke<string | null>('app_startup_link')
    .then((link) => {
      if (link) void openRef(link)
    })
    .catch(() => {})
  listen<string>('app-open-link', (link) => void openRef(link))
}

/** The app's own entries in the command palette. */
export function appCommands(): PaletteCommand[] {
  return [{ label: 'VoxBase settings', icon: 'settings', run: () => useApp.getState().setSettingsOpen(true) }]
}
