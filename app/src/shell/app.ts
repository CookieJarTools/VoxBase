import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { inTauri, listen } from '../lib/backend'
import { openRef } from './links'
import type { PaletteCommand } from './modules'
import { fail, toast } from './store'

/** Settings that belong to VoxBase as an app rather than to one module. They only exist inside the window. */
export interface AppPrefs {
  /** Closing the window hides it and leaves VoxBase running in the tray. */
  keepInTray: boolean
  startAtSignIn: boolean
  /** Look for a newer VoxBase each time it starts. */
  checkForUpdates: boolean
  /** This copy's version. */
  version: string
  /** Why this copy can't update itself, when it can't: a development build, or one installed from a package. */
  cannotUpdate: string | null
}

type Changeable = Pick<AppPrefs, 'keepInTray' | 'startAtSignIn' | 'checkForUpdates'>

export type UpdateState =
  | { step: 'idle' }
  | { step: 'checking' }
  | { step: 'current' }
  | { step: 'found'; version: string; notes: string | null }
  | { step: 'installing'; version: string; downloaded: number; total: number | null }

interface AppState {
  prefs: AppPrefs
  /** False in a browser tab, where there is no tray, nothing to start at sign-in and nothing to update. */
  available: boolean
  settingsOpen: boolean
  update: UpdateState
  setSettingsOpen(open: boolean): void
  change(patch: Partial<Changeable>): Promise<void>
  /** Looks for a newer VoxBase. `quiet` says nothing unless one is found, for the check at start-up. */
  checkForUpdate(quiet?: boolean): Promise<void>
  installUpdate(): Promise<void>
}

export const useApp = create<AppState>((set, get) => ({
  prefs: { keepInTray: false, startAtSignIn: false, checkForUpdates: true, version: '', cannotUpdate: null },
  available: inTauri,
  settingsOpen: false,
  update: { step: 'idle' },
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  change: async (patch) => {
    const before = get().prefs
    const { keepInTray, startAtSignIn, checkForUpdates } = { ...before, ...patch }
    // Show the switch moving at once; put it back if the system refuses.
    set({ prefs: { ...before, ...patch } })
    try {
      set({ prefs: await invoke<AppPrefs>('app_set_prefs', { prefs: { keepInTray, startAtSignIn, checkForUpdates } }) })
    } catch (error) {
      set({ prefs: before })
      fail(error)
    }
  },
  checkForUpdate: async (quiet = false) => {
    if (get().update.step === 'checking' || get().update.step === 'installing') return
    set({ update: { step: 'checking' } })
    try {
      const found = await invoke<{ version: string; notes: string | null } | null>('app_update_check')
      if (!found) return set({ update: { step: quiet ? 'idle' : 'current' } })
      set({ update: { step: 'found', ...found } })
      if (quiet) toast('info', `VoxBase ${found.version} is out`, { label: 'Update and restart', run: () => void get().installUpdate() })
    } catch (error) {
      set({ update: { step: 'idle' } })
      // A failed check at start-up, such as with no network, isn't worth interrupting anyone for.
      if (!quiet) fail(error)
    }
  },
  installUpdate: async () => {
    const { update } = get()
    if (update.step !== 'found') return
    set({ update: { step: 'installing', version: update.version, downloaded: 0, total: null } })
    try {
      // VoxBase restarts into the new version, so this only comes back if something went wrong.
      await invoke('app_update_install')
    } catch (error) {
      set({ update })
      fail(error)
    }
  }
}))

/** Run once as the window starts. */
export function startApp() {
  if (!inTauri) return
  void invoke<AppPrefs>('app_prefs')
    .then((prefs) => {
      useApp.setState({ prefs })
      if (prefs.checkForUpdates && !prefs.cannotUpdate) void useApp.getState().checkForUpdate(true)
    })
    .catch(() => {})
  listen<{ downloaded: number; total: number | null }>('app-update-progress', (progress) => {
    const { update } = useApp.getState()
    if (update.step === 'installing') useApp.setState({ update: { ...update, ...progress } })
  })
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
  const list: PaletteCommand[] = [{ label: 'VoxBase settings', icon: 'settings', run: () => useApp.getState().setSettingsOpen(true) }]
  const { available, prefs } = useApp.getState()
  if (available && !prefs.cannotUpdate) {
    list.push({
      label: 'Check for VoxBase updates',
      icon: 'download',
      run: () => {
        useApp.getState().setSettingsOpen(true)
        void useApp.getState().checkForUpdate()
      }
    })
  }
  return list
}
