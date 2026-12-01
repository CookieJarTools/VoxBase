import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { git, join, removeDir, tempDir, writeText } from '../test/node.js'
import { addWorktree, listWorktrees, lockWorktree, parseWorktrees, pruneWorktrees, removeWorktree, unlockWorktree, worktreeChanges } from './worktree'

vi.mock('../../../lib/backend', async () => (await import('../test/node.js')).backend)

describe('parseWorktrees', () => {
  const out = [
    'worktree /work/repo',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/main',
    '',
    'worktree /work/repo-feature',
    'HEAD 2222222222222222222222222222222222222222',
    'branch refs/heads/feature/x',
    'locked on a usb stick',
    '',
    'worktree /work/gone',
    'HEAD 3333333333333333333333333333333333333333',
    'detached',
    'prunable gitdir file points to non-existent location',
    ''
  ].join('\n')

  it('reads branches, locks and what can be pruned', () => {
    const trees = parseWorktrees(out, '/work/repo-feature/')
    expect(trees.map((tree) => tree.path)).toEqual(['/work/repo', '/work/repo-feature', '/work/gone'])
    expect(trees[0]).toMatchObject({ isMain: true, isCurrent: false, branch: 'main', head: '11111111' })
    expect(trees[1]).toMatchObject({ isMain: false, isCurrent: true, branch: 'feature/x', locked: true, lockedReason: 'on a usb stick' })
    expect(trees[2]).toMatchObject({ detached: true, prunable: true, branch: null, locked: false })
  })

  it('compares Windows paths without minding case or slashes', () => {
    const trees = parseWorktrees('worktree C:/Work/Repo\r\nHEAD 1111111111111111111111111111111111111111\r\nbare\r\n', 'c:\\work\\repo')
    expect(trees[0]).toMatchObject({ isCurrent: true, bare: true })
  })
})

describe('worktrees in a repository', () => {
  let dir = ''
  let repo = ''
  beforeEach(() => {
    dir = tempDir('voxbase-worktree-')
    repo = join(dir, 'repo')
    git(dir, 'init', '-q', '-b', 'main', 'repo')
    git(repo, 'config', 'user.email', 't@t')
    git(repo, 'config', 'user.name', 't')
    git(repo, 'config', 'commit.gpgsign', 'false')
    writeText(join(repo, 'a.txt'), 'a\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'one')
  })
  afterEach(() => removeDir(dir))

  it('adds, locks, and removes one', async () => {
    const side = join(dir, 'repo-side')
    await addWorktree(repo, { path: side, branch: 'side', create: true, base: 'main' })
    let trees = await listWorktrees(repo)
    expect(trees).toHaveLength(2)
    expect(trees[1]).toMatchObject({ branch: 'side', isMain: false, isCurrent: false })
    // Seen from inside it, it is the current one.
    expect((await listWorktrees(side))[1].isCurrent).toBe(true)

    await lockWorktree(repo, side, 'keep')
    expect((await listWorktrees(repo))[1]).toMatchObject({ locked: true, lockedReason: 'keep' })
    await expect(removeWorktree(repo, side, false)).rejects.toThrow()
    await unlockWorktree(repo, side)

    // Uncommitted work stops a plain removal; the list of it is what the question names.
    writeText(join(side, 'new.txt'), 'x')
    writeText(join(side, 'a.txt'), 'changed\n')
    expect((await worktreeChanges(side)).sort()).toEqual(['a.txt', 'new.txt'])
    await expect(removeWorktree(repo, side, false)).rejects.toThrow()
    await removeWorktree(repo, side, true)
    trees = await listWorktrees(repo)
    expect(trees).toHaveLength(1)
    expect(git(repo, 'branch', '--list', 'side')).toContain('side')
  })

  it('checks out an existing branch, and prunes a folder that was deleted', async () => {
    git(repo, 'branch', 'other')
    const other = join(dir, 'other')
    await addWorktree(repo, { path: other, branch: 'other', create: false })
    await expect(addWorktree(repo, { path: join(dir, 'again'), branch: 'other', create: false })).rejects.toThrow()
    await expect(addWorktree(repo, { path: '', branch: 'x', create: true })).rejects.toThrow(/folder/)
    removeDir(other)
    expect((await listWorktrees(repo))[1].prunable).toBe(true)
    await pruneWorktrees(repo)
    expect(await listWorktrees(repo)).toHaveLength(1)
  })
})
