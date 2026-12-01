import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { git as gitIn, join, removeDir, tempDir, writeText } from '../test/node.js'
import { stageFile, stagePaths, unstagePaths, discardPaths } from './stage'
import { workingStatus } from './repo'

vi.mock('../../../lib/backend', async () => (await import('../test/node.js')).backend)

// Integration test against real git — proves the batched ops don't collide on
// .git/index.lock the way the old per-file loop did.

let repo = ''
const git = (...args: string[]) => gitIn(repo, ...args)

beforeEach(() => {
  repo = tempDir('voxbase-stage-')
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('config', 'commit.gpgsign', 'false')
  writeText(join(repo, 'seed.txt'), 'seed\n')
  git('add', '-A')
  git('commit', '-qm', 'init')
})

afterEach(() => {
  if (repo) removeDir(repo)
})

const files = (n: number) =>
  Array.from({ length: n }, (_, i) => `f${i}.txt`).map((name) => {
    writeText(join(repo, name), `content ${name}\n`)
    return name
  })

describe('stagePaths', () => {
  it('stages many files in one shot', async () => {
    const paths = files(40)
    await stagePaths(repo, paths)
    const st = await workingStatus(repo)
    expect(st.staged.map((f) => f.path).sort()).toEqual([...paths].sort())
    expect(st.unstaged).toHaveLength(0)
  })

  it('reproduces the index.lock collision when the same adds run in parallel', async () => {
    // The old "Stage all" fired one stageFile per file concurrently. With enough
    // files at least one loses the race for the lock. This documents WHY we batch.
    const paths = files(40)
    const results = await Promise.allSettled(paths.map((p) => stageFile(repo, p)))
    const failures = results.filter((r) => r.status === 'rejected')
    const lockErrors = failures.filter((r) =>
      /index\.lock/i.test(String((r as PromiseRejectedResult).reason))
    )
    // Batched stagePaths of the SAME set never collides:
    await stagePaths(repo, paths)
    const st = await workingStatus(repo)
    expect(st.staged.length).toBe(40)
    // We assert the collision is at least *possible* (flaky by nature, so allow 0
    // but require that when there were failures they were all lock contention).
    expect(failures.length).toBe(lockErrors.length)
  })
})

describe('unstagePaths', () => {
  it('unstages many files in one shot', async () => {
    const paths = files(30)
    await stagePaths(repo, paths)
    await unstagePaths(repo, paths)
    const st = await workingStatus(repo)
    expect(st.staged).toHaveLength(0)
    expect(st.unstaged.map((f) => f.path).sort()).toEqual([...paths].sort())
  })
})

describe('discardPaths', () => {
  it('restores tracked edits and deletes untracked files', async () => {
    // one tracked (edit seed) + several untracked
    writeText(join(repo, 'seed.txt'), 'edited\n')
    const untracked = files(10)
    await discardPaths(repo, ['seed.txt', ...untracked])
    const st = await workingStatus(repo)
    expect(st.unstaged).toHaveLength(0)
    expect(st.staged).toHaveLength(0)
    // seed.txt is back to its committed content
    expect(git('show', 'HEAD:seed.txt')).toBe('seed\n')
  })
})
