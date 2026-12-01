import type { ModuleEntry } from '../shell/modules'

/**
 * In sidebar order; Ctrl+1 to Ctrl+6 follow it. Each module's code loads on its own, so a heavy one (the
 * editor) costs nothing until it is opened, and one that fails to load leaves the others working.
 */
export const MODULES: ModuleEntry[] = [
  { id: 'mail', label: 'Mail', icon: 'mail', load: () => import('./mail') },
  { id: 'issues', label: 'Issues', icon: 'issues', load: () => import('./issues') },
  { id: 'notes', label: 'Notes', icon: 'note', load: () => import('./notes') },
  { id: 'git', label: 'Git', icon: 'branch', load: () => import('./git') },
  { id: 'editor', label: 'Code', icon: 'code', load: () => import('./editor') },
  { id: 'launcher', label: 'Voxear', icon: 'cube', load: () => import('./launcher') }
]
