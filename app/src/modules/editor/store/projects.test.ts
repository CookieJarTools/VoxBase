import '../testing/globals'
import { beforeAll, describe, expect, it } from 'vitest'

// A stand-in for the browser's localStorage, installed before the stores load, with a project kept from before.
const storage = new Map<string, string>([['voxbase.editor.root', JSON.stringify('/home/me/CubeGame')]])
beforeAll(() => {
  ;(globalThis as any).localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k)
  }
  ;(globalThis as any).window = { setTimeout, clearTimeout, addEventListener: () => {} }
})

describe('projects', () => {
  it('starts from the folder that was open, adds folders as they open and keeps their order', async () => {
    const { useStore } = await import('./store')
    expect(useStore.getState().projects).toEqual(['/home/me/CubeGame'])

    useStore.getState().openFolder('/home/me/Tools')
    useStore.getState().openFolder('/home/me/cubegame')
    expect(useStore.getState().projects).toEqual(['/home/me/CubeGame', '/home/me/Tools'])
    expect(useStore.getState().root).toBe('/home/me/cubegame')
    expect(JSON.parse(storage.get('voxbase.editor.projects')!)).toEqual(['/home/me/CubeGame', '/home/me/Tools'])
  })

  it('removes a project from the list and the recent folders, leaving the open folder alone', async () => {
    const { useStore } = await import('./store')
    useStore.getState().removeProject('/home/me/Tools')
    expect(useStore.getState().projects).toEqual(['/home/me/CubeGame'])
    expect(useStore.getState().recent.some((p) => p === '/home/me/Tools')).toBe(false)
    expect(useStore.getState().root).toBe('/home/me/cubegame')
    expect(JSON.parse(storage.get('voxbase.editor.projects')!)).toEqual(['/home/me/CubeGame'])
  })

  it('shows each project only its own terminals, and everywhere those started with no folder', async () => {
    const { inProject } = await import('../terminal/terminals')
    const terminal = (root: string | null) => ({ id: 1, title: 'Terminal 1', kind: 'shell' as const, root })
    expect(inProject(terminal('/home/me/CubeGame'), '/home/me/cubegame')).toBe(true)
    expect(inProject(terminal('/home/me/Tools'), '/home/me/CubeGame')).toBe(false)
    expect(inProject(terminal(null), '/home/me/Tools')).toBe(true)
    expect(inProject(terminal('/home/me/Tools'), null)).toBe(false)
  })
})
