import type { MouseEvent } from 'react'
import { create } from 'zustand'
import { messageOf } from '../lib/backend'
import type { IconName } from './Icon'

export type ModuleId = 'mail' | 'issues' | 'notes' | 'git' | 'editor' | 'launcher'

export interface Toast {
  id: number
  kind: 'ok' | 'error' | 'info'
  message: string
  action?: { label: string; run: () => void }
}

export type MenuEntry = { label: string; icon?: IconName; danger?: boolean; run: () => void } | 'divider'

interface ConfirmRequest {
  title: string
  message: string
  confirm: string
  danger?: boolean
  resolve(answer: boolean): void
}

interface PromptRequest {
  title: string
  label: string
  confirm: string
  value?: string
  placeholder?: string
  /** Lets the field be left empty, for something optional such as a note on a stash. */
  allowEmpty?: boolean
  resolve(answer: string | null): void
}

interface ShellState {
  module: ModuleId
  /** Modules that have been opened stay mounted, so an editor or a terminal keeps its state. */
  opened: ModuleId[]
  /** When hidden, the sidebar stays out of the way and slides in while the pointer is at the left edge. */
  sidebarHidden: boolean
  palette: boolean
  toasts: Toast[]
  confirmRequest: ConfirmRequest | null
  promptRequest: PromptRequest | null
  menu: { x: number; y: number; items: MenuEntry[] } | null

  setModule(module: ModuleId): void
  toggleSidebar(): void
  setPalette(open: boolean): void
  toast(kind: Toast['kind'], message: string, action?: Toast['action']): void
  dismissToast(id: number): void
  confirm(request: Omit<ConfirmRequest, 'resolve'>): Promise<boolean>
  prompt(request: Omit<PromptRequest, 'resolve'>): Promise<string | null>
  openMenu(x: number, y: number, items: MenuEntry[]): void
  closeMenu(): void
}

const MODULE_KEY = 'voxbase.module'
const SIDEBAR_KEY = 'voxbase.sidebarHidden'
const MODULES: ModuleId[] = ['mail', 'issues', 'notes', 'git', 'editor', 'launcher']

function lastModule(): ModuleId {
  const saved = localStorage.getItem(MODULE_KEY) as ModuleId | null
  return saved && MODULES.includes(saved) ? saved : 'issues'
}

let nextToast = 1

export const useShell = create<ShellState>((set, get) => {
  const module = lastModule()
  return {
    module,
    opened: [module],
    sidebarHidden: localStorage.getItem(SIDEBAR_KEY) === '1',
    palette: false,
    toasts: [],
    confirmRequest: null,
    promptRequest: null,
    menu: null,

    setModule: (module) => {
      localStorage.setItem(MODULE_KEY, module)
      set((state) => ({ module, palette: false, opened: state.opened.includes(module) ? state.opened : [...state.opened, module] }))
    },
    toggleSidebar: () => {
      const sidebarHidden = !get().sidebarHidden
      localStorage.setItem(SIDEBAR_KEY, sidebarHidden ? '1' : '0')
      set({ sidebarHidden })
    },
    setPalette: (palette) => set({ palette }),

    toast: (kind, message, action) => {
      const id = nextToast++
      set((state) => ({ toasts: [...state.toasts.slice(-3), { id, kind, message, action }] }))
      setTimeout(() => get().dismissToast(id), kind === 'error' ? 9000 : action ? 7000 : 4500)
    },
    dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),

    confirm: (request) =>
      new Promise((resolve) => {
        set({
          confirmRequest: {
            ...request,
            resolve: (answer) => {
              set({ confirmRequest: null })
              resolve(answer)
            }
          }
        })
      }),
    prompt: (request) =>
      new Promise((resolve) => {
        set({
          promptRequest: {
            ...request,
            resolve: (answer) => {
              set({ promptRequest: null })
              resolve(answer)
            }
          }
        })
      }),

    openMenu: (x, y, items) => set({ menu: { x, y, items } }),
    closeMenu: () => set({ menu: null })
  }
})

/** Shortcuts for code outside React. */
export const toast = (kind: Toast['kind'], message: string, action?: Toast['action']) => useShell.getState().toast(kind, message, action)
export const confirm = (request: Omit<ConfirmRequest, 'resolve'>) => useShell.getState().confirm(request)
export const prompt = (request: Omit<PromptRequest, 'resolve'>) => useShell.getState().prompt(request)

/** Shows why something failed. Use as `.catch(fail)`. */
export function fail(error: unknown) {
  toast('error', messageOf(error))
}

/** Shows a menu under the element that was clicked, or at the pointer for a right-click. */
export function menuAt(event: MouseEvent, items: MenuEntry[]) {
  event.preventDefault()
  event.stopPropagation()
  const rect = event.currentTarget.getBoundingClientRect()
  const x = event.type === 'contextmenu' ? event.clientX : rect.right
  const y = event.type === 'contextmenu' ? event.clientY : rect.bottom + 4
  useShell.getState().openMenu(x, y, items)
}
