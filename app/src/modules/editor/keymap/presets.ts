import { DOUBLE_SHIFT, normalizeShortcut } from './keys'

export type PresetId = 'voxbase' | 'rider' | 'vscode' | 'visualstudio'

export interface Preset {
  id: PresetId
  label: string
  description: string
  bindings: Record<string, string[]>
}

/**
 * Rider's defaults (its IntelliJ-style Windows keymap), which the VoxBase preset
 * builds on. The shell keeps Ctrl+K and Ctrl+1 to Ctrl+6, so no preset binds those.
 * Search Everywhere is on double Shift in every preset.
 */
const RIDER: Record<string, string[]> = {
  'app.settings': ['Ctrl+Alt+S'],
  'app.actions': ['Ctrl+Shift+A'],
  'view.splitRight': [],
  'view.otherPane': [],
  'run.run': ['Shift+F10'],
  'run.debug': ['Shift+F9'],
  'run.stop': ['Ctrl+F2'],
  'debug.toggleBreakpoint': ['Ctrl+F8'],
  'debug.resume': ['F9'],
  'debug.stepOver': ['F8'],
  'debug.stepInto': ['F7'],
  'debug.stepOut': ['Shift+F8'],
  'debug.pause': [],
  'debug.restart': ['Ctrl+F5'],
  'view.debugPanel': ['Alt+5'],
  'run.tests': [],
  'run.rerunTests': [],
  'view.runPanel': ['Alt+4'],
  'view.testsPanel': ['Alt+8'],
  // Rider's own key is Ctrl+K, which opens VoxBase's palette.
  'git.commit': ['Ctrl+Alt+K'],
  'git.blame': [],
  'git.diff': [],
  'git.nextChange': ['Ctrl+Alt+Shift+Down'],
  'git.previousChange': ['Ctrl+Alt+Shift+Up'],
  'view.terminal': ['Alt+F12'],
  'view.newTerminal': [],
  'view.panel': [],
  'search.everywhere': [DOUBLE_SHIFT, 'Ctrl+T'],
  'search.text': ['Ctrl+Shift+F'],
  'search.find': ['Ctrl+F'],
  'search.replace': ['Ctrl+R'],
  'search.next': ['F3'],
  'search.previous': ['Shift+F3'],
  'nav.file': ['Ctrl+Shift+N'],
  'nav.type': ['Ctrl+N'],
  'nav.symbol': ['Ctrl+Alt+Shift+N'],
  'nav.structure': ['Ctrl+F12'],
  'nav.line': ['Ctrl+G'],
  'nav.recent': ['Ctrl+E'],
  'nav.back': ['Ctrl+Alt+Left', 'Ctrl+-'],
  'nav.forward': ['Ctrl+Alt+Right', 'Ctrl+Shift+-'],
  'nav.definition': ['F12', 'Ctrl+B'],
  'nav.usages': ['Shift+F12', 'Alt+F7'],
  'problems.next': ['F8'],
  'problems.previous': ['Shift+F8'],
  'problems.list': ['Alt+6'],
  'edit.save': ['Ctrl+S'],
  'edit.closeTab': ['Ctrl+F4'],
  'edit.rename': ['F2', 'Shift+F6'],
  'edit.suggest': ['Ctrl+Space'],
  'edit.paramInfo': ['Ctrl+P'],
  'edit.quickFix': ['Alt+Enter'],
  'edit.format': ['Ctrl+Alt+L'],
  'edit.comment': ['Ctrl+/'],
  'edit.duplicateLine': ['Ctrl+D'],
  'edit.deleteLine': ['Ctrl+Y'],
  'edit.moveLineUp': ['Ctrl+Shift+Up', 'Alt+Shift+Up'],
  'edit.moveLineDown': ['Ctrl+Shift+Down', 'Alt+Shift+Down'],
  'edit.selectNext': ['Alt+J'],
  // Rider has no default keys for font size.
  'editor.fontUp': [],
  'editor.fontDown': []
}

const VOXBASE: Record<string, string[]> = {
  ...RIDER,
  // The familiar Ctrl+, / Ctrl+P / Ctrl+W on top of Rider's keys.
  'app.settings': ['Ctrl+,'],
  'app.actions': ['Ctrl+Shift+A', 'Ctrl+Shift+P'],
  'nav.file': ['Ctrl+P', 'Ctrl+Shift+N'],
  'nav.back': ['Ctrl+Alt+Left', 'Alt+Left'],
  'nav.forward': ['Ctrl+Alt+Right', 'Alt+Right'],
  'edit.closeTab': ['Ctrl+W', 'Ctrl+F4'],
  'edit.paramInfo': ['Ctrl+Shift+Space'],
  'view.splitRight': ['Ctrl+\\'],
  'view.terminal': ['Alt+F12', 'Ctrl+`'],
  'editor.fontUp': ['Ctrl+='],
  'editor.fontDown': ['Ctrl+Shift+-']
}

const VSCODE: Record<string, string[]> = {
  'app.settings': ['Ctrl+,'],
  'app.actions': ['Ctrl+Shift+P', 'F1'],
  'view.splitRight': ['Ctrl+\\'],
  'git.commit': ['Ctrl+Shift+G'],
  'run.run': ['Ctrl+F5'],
  'run.debug': ['F5'],
  'run.stop': ['Shift+F5'],
  'debug.toggleBreakpoint': ['F9'],
  'debug.resume': ['F5'],
  'debug.stepOver': ['F10'],
  'debug.stepInto': ['F11'],
  'debug.stepOut': ['Shift+F11'],
  'debug.pause': ['F6'],
  'debug.restart': ['Ctrl+Shift+F5'],
  'view.terminal': ['Ctrl+`'],
  'view.newTerminal': ['Ctrl+Shift+`'],
  'view.panel': ['Ctrl+J'],
  'search.everywhere': [DOUBLE_SHIFT, 'Ctrl+T'],
  'search.text': ['Ctrl+Shift+F'],
  'search.find': ['Ctrl+F'],
  'search.replace': ['Ctrl+H'],
  'search.next': ['F3'],
  'search.previous': ['Shift+F3'],
  'nav.file': ['Ctrl+P'],
  'nav.type': [],
  'nav.symbol': [],
  'nav.structure': ['Ctrl+Shift+O'],
  'nav.line': ['Ctrl+G'],
  'nav.recent': ['Ctrl+E'],
  'nav.back': ['Alt+Left'],
  'nav.forward': ['Alt+Right'],
  'nav.definition': ['F12'],
  'nav.usages': ['Shift+F12'],
  'problems.next': ['F8'],
  'problems.previous': ['Shift+F8'],
  'problems.list': ['Ctrl+Shift+M'],
  'edit.save': ['Ctrl+S'],
  'edit.closeTab': ['Ctrl+W'],
  'edit.rename': ['F2'],
  'edit.suggest': ['Ctrl+Space'],
  'edit.paramInfo': ['Ctrl+Shift+Space'],
  'edit.quickFix': ['Ctrl+.'],
  'edit.format': ['Shift+Alt+F'],
  'edit.comment': ['Ctrl+/'],
  'edit.duplicateLine': ['Shift+Alt+Down'],
  'edit.deleteLine': ['Ctrl+Shift+K'],
  'edit.moveLineUp': ['Alt+Up'],
  'edit.moveLineDown': ['Alt+Down'],
  'edit.selectNext': ['Ctrl+D'],
  'editor.fontUp': ['Ctrl+='],
  'editor.fontDown': ['Ctrl+-']
}

const VISUAL_STUDIO: Record<string, string[]> = {
  'app.settings': ['Ctrl+,'],
  'app.actions': ['Ctrl+Q'],
  'run.run': ['Ctrl+F5'],
  'run.debug': ['F5'],
  'run.stop': ['Shift+F5'],
  'debug.toggleBreakpoint': ['F9'],
  'debug.resume': ['F5'],
  'debug.stepOver': ['F10'],
  'debug.stepInto': ['F11'],
  'debug.stepOut': ['Shift+F11'],
  'debug.pause': ['F6'],
  'debug.restart': ['Ctrl+Shift+F5'],
  'view.terminal': ['Ctrl+`'],
  'search.everywhere': [DOUBLE_SHIFT, 'Ctrl+T'],
  'search.text': ['Ctrl+Shift+F'],
  'search.find': ['Ctrl+F'],
  'search.replace': ['Ctrl+H'],
  'search.next': ['F3'],
  'search.previous': ['Shift+F3'],
  'nav.file': ['Ctrl+Shift+T'],
  // Visual Studio's own key is Ctrl+1, which switches module in VoxBase.
  'nav.type': ['Ctrl+Shift+1'],
  'nav.symbol': ['Ctrl+Shift+Alt+T'],
  'nav.structure': ['Alt+\\'],
  'nav.line': ['Ctrl+G'],
  'nav.recent': ['Ctrl+Tab'],
  'nav.back': ['Ctrl+-'],
  'nav.forward': ['Ctrl+Shift+-'],
  'nav.definition': ['F12'],
  'nav.usages': ['Shift+F12'],
  'problems.next': ['F8'],
  'problems.previous': ['Shift+F8'],
  'edit.save': ['Ctrl+S'],
  'edit.closeTab': ['Ctrl+F4'],
  'edit.rename': ['F2'],
  'edit.suggest': ['Ctrl+Space', 'Ctrl+J'],
  'edit.paramInfo': ['Ctrl+Shift+Space'],
  'edit.quickFix': ['Ctrl+.', 'Alt+Enter'],
  'edit.format': ['Ctrl+Alt+F'],
  'edit.comment': ['Ctrl+/'],
  'edit.duplicateLine': ['Ctrl+D'],
  'edit.deleteLine': ['Ctrl+Shift+L'],
  'edit.moveLineUp': ['Alt+Up'],
  'edit.moveLineDown': ['Alt+Down'],
  'edit.selectNext': ['Shift+Alt+.'],
  'editor.fontUp': ['Ctrl+Shift+.'],
  'editor.fontDown': ['Ctrl+Shift+,']
}

/** Bindings above are written as people say them; store them in canonical form so they match key presses. */
function canonical(bindings: Record<string, string[]>): Record<string, string[]> {
  return Object.fromEntries(Object.entries(bindings).map(([id, keys]) => [id, keys.map(normalizeShortcut)]))
}

export const PRESETS: Record<PresetId, Preset> = {
  voxbase: {
    id: 'voxbase',
    label: 'VoxBase',
    description: 'Rider keys, plus Ctrl+P, Ctrl+W and Ctrl+,',
    bindings: canonical(VOXBASE)
  },
  rider: { id: 'rider', label: 'Rider', description: 'JetBrains Rider defaults', bindings: canonical(RIDER) },
  vscode: { id: 'vscode', label: 'VS Code', description: 'Visual Studio Code defaults', bindings: canonical(VSCODE) },
  visualstudio: { id: 'visualstudio', label: 'Visual Studio', description: 'Visual Studio defaults', bindings: canonical(VISUAL_STUDIO) }
}

export const PRESET_ORDER: PresetId[] = ['voxbase', 'rider', 'vscode', 'visualstudio']
