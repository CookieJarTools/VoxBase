import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { git, join, readText, removeDir, tempDir, writeText } from '../test/node.js'
import { mergeCurrent } from './branchops'
import { mergeContinue, mergeState, writeResolved } from './conflicts'

vi.mock('../../../lib/backend', async () => (await import('../test/node.js')).backend)

let repo = ''
const g = (...args: string[]) => git(repo, ...args)

beforeEach(() => {
  repo = tempDir('voxbase-merge-')
  g('init', '-q', '-b', 'main')
  g('config', 'user.email', 't@t')
  g('config', 'user.name', 't')
  g('config', 'commit.gpgsign', 'false')
  writeText(join(repo, 'f.txt'), 'base\n')
  g('add', '-A')
  g('commit', '-qm', 'base')
  // feature branch changes the same line
  g('checkout', '-qb', 'feature')
  writeText(join(repo, 'f.txt'), 'feature change\n')
  g('add', '-A')
  g('commit', '-qm', 'feature edit')
  // main changes it differently
  g('checkout', '-q', 'main')
  writeText(join(repo, 'f.txt'), 'main change\n')
  g('add', '-A')
  g('commit', '-qm', 'main edit')
})

afterEach(() => removeDir(repo))

describe('merge conflict → resolve → continue', () => {
  it('leaves a conflicting merge in progress, then completes after resolution', async () => {
    const outcome = await mergeCurrent(repo, 'feature', 'merge')
    expect(outcome).toMatchObject({ ok: false, conflict: true })

    const state = await mergeState(repo)
    expect(state.inProgress).toBe(true)
    expect(state.kind).toBe('merge')
    expect(state.conflicted.map((f) => f.path)).toContain('f.txt')

    // Resolve (as an external editor would: write final content + stage it).
    await writeResolved(repo, 'f.txt', 'reconciled\n')

    const after = await mergeContinue(repo)
    expect(after.inProgress).toBe(false)
    expect(readText(join(repo, 'f.txt'))).toBe('reconciled\n')
    // a real merge commit with two parents was created
    expect(g('rev-list', '--count', '--merges', 'HEAD').trim()).toBe('1')
    expect(g('log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2)
  })

  it('refuses to START a merge when uncommitted changes would be overwritten', async () => {
    // dirty the conflicting file without committing
    writeText(join(repo, 'f.txt'), 'uncommitted local work\n')
    await expect(mergeCurrent(repo, 'feature', 'merge')).rejects.toThrow(
      /overwritten by merge|commit your changes or stash/i
    )
    // and no merge was started
    expect((await mergeState(repo)).inProgress).toBe(false)
  })
})
