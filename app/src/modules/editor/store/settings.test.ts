import { testStorage } from '../testing/globals'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// No test may reach a running back end: that would write the real ~/.whisk/settings.json.
vi.mock('../../../lib/backend', () => ({
  inTauri: false,
  call: () => Promise.reject(new Error('no back end in tests')),
  listen: () => () => {},
  messageOf: (error: unknown) => String(error)
}))

// What the settings file held when the editor last ran, in Whisk's own shape.
testStorage.set(
  'voxbase.editor.shared',
  JSON.stringify({
    'whisk.settings': { keymapPreset: 'whisk', keyOverrides: { whisk: { 'edit.save': ['Ctrl+Alt+S'] }, rider: {} }, hideTitleBar: true, editorFontSize: 14, autoUpdate: false },
    'whisk.recent': ['/home/me/Game']
  })
)

let settings: typeof import('./settings')
let shared: typeof import('./shared')

beforeAll(async () => {
  settings = await import('./settings')
  shared = await import('./shared')
})

describe('settings shared with Whisk', () => {
  it('reads Whisk’s settings, with its own preset as the VoxBase one', () => {
    const s = settings.useSettings.getState()
    expect(s.keymapPreset).toBe('voxbase')
    expect(s.keyOverrides.voxbase).toEqual({ 'edit.save': ['Ctrl+Alt+S'] })
    expect(s.editorFontSize).toBe(14)
    expect(s.codeLens).toBe(true)
  })

  it('saves in Whisk’s shape and keeps the fields only Whisk has', () => {
    settings.useSettings.getState().set({ wordWrap: true })
    const saved = shared.getShared<Record<string, any>>('whisk.settings', {})
    expect(saved.wordWrap).toBe(true)
    expect(saved.keymapPreset).toBe('whisk')
    expect(saved.keyOverrides.whisk).toEqual({ 'edit.save': ['Ctrl+Alt+S'] })
    expect(saved.keyOverrides.voxbase).toBeUndefined()
    expect(saved.hideTitleBar).toBe(true)
    expect(saved.autoUpdate).toBe(false)
    expect(shared.getShared('whisk.recent', [])).toEqual(['/home/me/Game'])
  })
})
