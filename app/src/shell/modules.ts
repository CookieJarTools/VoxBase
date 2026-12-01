import type { ComponentType } from 'react'
import { create } from 'zustand'
import { messageOf } from '../lib/backend'
import { MODULES } from '../modules'
import type { IconName } from './Icon'
import type { ModuleId } from './store'

export interface PaletteCommand {
  label: string
  /** Shown faintly on the right: a shortcut, a path, a project. */
  hint?: string
  icon: IconName
  run: () => void
}

/**
 * One part of VoxBase. A module owns its folder under `src/modules`, its styles and its back-end commands;
 * the shell gives it a place in the sidebar, the main area, and the command palette.
 */
export interface ModuleDef {
  id: ModuleId
  label: string
  icon: IconName
  /** Fills the main area. It stays mounted once opened, hidden while another module is in front. */
  View: ComponentType
  /** The module's own navigation, shown in the sidebar under the module list while it is in front. */
  Nav?: ComponentType
  /** A hook returning the number shown beside the module's name, such as unread mail. Zero shows nothing. */
  useBadge?: () => number
  /** The module's entries in the command palette, read each time the palette opens. */
  commands?: () => PaletteCommand[]
  /** Shortcuts while the module is in front and no text field has focus. Return true when handled. */
  onKey?: (event: KeyboardEvent) => boolean
}

/** What the shell knows about a module before its code has loaded. */
export interface ModuleEntry {
  id: ModuleId
  label: string
  icon: IconName
  load: () => Promise<{ default: ModuleDef }>
}

interface LoadedState {
  defs: Partial<Record<ModuleId, ModuleDef>>
  /** Why a module's code couldn't load. */
  failed: Partial<Record<ModuleId, string>>
  ensure(id: ModuleId): void
}

const loading = new Set<ModuleId>()

export const useModules = create<LoadedState>((set, get) => ({
  defs: {},
  failed: {},
  ensure: (id) => {
    if (loading.has(id) || get().defs[id]) return
    loading.add(id)
    const entry = MODULES.find((module) => module.id === id)
    entry
      ?.load()
      .then((loaded) => set((state) => ({ defs: { ...state.defs, [id]: loaded.default } })))
      .catch((error) => set((state) => ({ failed: { ...state.failed, [id]: messageOf(error) } })))
      .finally(() => loading.delete(id))
  }
}))
