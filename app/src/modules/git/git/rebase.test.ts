import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { git, join, readText, removeDir, tempDir, writeText } from '../test/node.js'
import type { RebaseStep } from '../lib/rebase-todo'
import { mergeAbort, mergeContinue, mergeState, writeResolved } from './conflicts'
import { listBranchCommits, pushedIn, pushedSince, runInteractiveRebase } from './rebase'

vi.mock('../../../lib/backend', async () => (await import('../test/node.js')).backend)

let repo = ''
const g = (...args: string[]) => git(repo, ...args)
const subjects = () => g('log', '--format=%s').trim().split('\n')

function commit(file: string, text: string, message: string) {
  writeText(join(repo, file), text)
  g('add', '-A')
  g('commit', '-qm', message)
}

/** The newest `count` commits, oldest first, as the rebase screen plans them. */
async function plan(count: number, actions: Partial<Record<string, Partial<RebaseStep>>> = {}): Promise<RebaseStep[]> {
  const commits = (await listBranchCommits(repo, 30)).slice(0, count).reverse()
  return commits.map((item) => ({ hash: item.hash, subject: item.subject, action: 'pick', ...actions[item.subject] }))
}

beforeEach(() => {
  repo = tempDir('voxbase-rebase-')
  g('init', '-q', '-b', 'main')
  g('config', 'user.email', 't@t')
  g('config', 'user.name', 't')
  g('config', 'commit.gpgsign', 'false')
  commit('a.txt', 'a\n', 'one')
  commit('b.txt', 'b\n', 'two')
  commit('c.txt', 'c\n', 'three')
  commit('d.txt', 'd\n', 'four')
})

afterEach(() => removeDir(repo))

describe('runInteractiveRebase', () => {
  it('lists the branch newest first, with parents', async () => {
    const commits = await listBranchCommits(repo, 3)
    expect(commits.map((item) => item.subject)).toEqual(['four', 'three', 'two'])
    expect(commits[0].parents).toEqual([commits[1].hash])
  })

  it('reorders, squashes, rewords and drops in one go', async () => {
    const steps = await plan(3, { three: { action: 'drop' }, four: { action: 'reword', message: "four, but it's better" } })
    // four before two, and two folded into it.
    const [two, three, four] = steps
    const base = g('rev-parse', 'HEAD~3').trim()
    const outcome = await runInteractiveRebase(repo, base, [four, { ...two, action: 'fixup' }, three])
    expect(outcome).toEqual({ ok: true, conflict: false })
    expect(subjects()).toEqual(["four, but it's better", 'one'])
    expect(g('ls-files').trim().split('\n')).toEqual(['a.txt', 'b.txt', 'd.txt'])
    expect((await mergeState(repo)).inProgress).toBe(false)
  })

  it('rebases from the root commit when there is no base', async () => {
    const steps = await plan(4, { two: { action: 'squash' } })
    await runInteractiveRebase(repo, null, steps)
    expect(subjects()).toEqual(['four', 'three', 'one'])
    expect(g('log', '-1', '--format=%B', 'HEAD~2')).toContain('two')
  })

  it('refuses a plan that makes no sense, before touching anything', async () => {
    const head = g('rev-parse', 'HEAD').trim()
    const steps = await plan(2, { three: { action: 'squash' } })
    await expect(runInteractiveRebase(repo, g('rev-parse', 'HEAD~2').trim(), steps)).rejects.toThrow(/nothing above it/)
    expect(g('rev-parse', 'HEAD').trim()).toBe(head)
  })

  it('pauses at an edit step, and carries on when asked', async () => {
    const steps = await plan(2, { three: { action: 'edit' } })
    const outcome = await runInteractiveRebase(repo, g('rev-parse', 'HEAD~2').trim(), steps)
    expect(outcome.ok).toBe(true)
    const paused = await mergeState(repo)
    expect(paused).toMatchObject({ inProgress: true, kind: 'rebase', conflicted: [] })
    expect((await mergeContinue(repo)).inProgress).toBe(false)
    expect(subjects()).toEqual(['four', 'three', 'two', 'one'])
  })

  it('leaves a conflict in progress for the resolver, which can finish or abort it', async () => {
    commit('a.txt', 'changed once\n', 'five')
    commit('a.txt', 'changed twice\n', 'six')
    const before = g('rev-parse', 'HEAD').trim()
    const [five, six] = await plan(2)
    const base = g('rev-parse', 'HEAD~2').trim()

    expect(await runInteractiveRebase(repo, base, [six, five])).toEqual({ ok: false, conflict: true })
    const state = await mergeState(repo)
    expect(state.kind).toBe('rebase')
    expect(state.conflicted.map((file) => file.path)).toEqual(['a.txt'])
    await mergeAbort(repo)
    expect(g('rev-parse', 'HEAD').trim()).toBe(before)

    await runInteractiveRebase(repo, base, [six, five])
    await writeResolved(repo, 'a.txt', 'settled\n')
    let after = await mergeContinue(repo)
    // The second commit conflicts with what the first was settled as.
    if (after.inProgress) {
      await writeResolved(repo, 'a.txt', 'settled again\n')
      after = await mergeContinue(repo)
    }
    expect(after.inProgress).toBe(false)
    expect(readText(join(repo, 'a.txt'))).toMatch(/^settled/)
  })
})

describe('pushed commits', () => {
  it('counts the commits a remote already has', async () => {
    const remote = tempDir('voxbase-rebase-remote-')
    try {
      git(remote, 'init', '-q', '--bare')
      g('remote', 'add', 'origin', remote)
      expect(await pushedSince(repo, g('rev-parse', 'HEAD~1').trim())).toBe(0)
      g('push', '-q', 'origin', 'HEAD~1:refs/heads/main')
      g('fetch', '-q', 'origin')
      // Of the last three commits, the newest one is still only here.
      expect(await pushedSince(repo, g('rev-parse', 'HEAD~2').trim())).toBe(2)
      expect(await pushedSince(repo, g('rev-parse', 'HEAD').trim())).toBe(0)
      expect(await pushedSince(repo, null)).toBe(3)
      expect(await pushedIn(repo, 'HEAD~1..HEAD')).toBe(0)
    } finally {
      removeDir(remote)
    }
  })
})
