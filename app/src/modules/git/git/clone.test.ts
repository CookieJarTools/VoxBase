import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { git, join, readText, removeDir, tempDir, writeText } from '../test/node.js'
import { cloneRepo, isBenignCloneCheckoutFailure } from './clone'
import { createRepo } from './create'

vi.mock('../../../lib/backend', async () => (await import('../test/node.js')).backend)

describe('isBenignCloneCheckoutFailure', () => {
  it('detects the Git 2.45 clone-protection / hook failure', () => {
    const stderr =
      'Updating files: 100% (867/867), done.\n' +
      'fatal: active `post-checkout` hook found during `git clone`: ' +
      'F:/Dev/SpaceGame/.git/hooks/post-checkout For security reasons, this is disallowed by default. ' +
      'If this is intentional and the hook should actually be run, please run the command again with ' +
      '`GIT_CLONE_PROTECTION_ACTIVE=false`\n' +
      'warning: Clone succeeded, but checkout failed.'
    expect(isBenignCloneCheckoutFailure(stderr)).toBe(true)
  })

  it('matches the short "Clone succeeded, but checkout failed" warning alone', () => {
    expect(isBenignCloneCheckoutFailure('warning: Clone succeeded, but checkout failed.')).toBe(true)
  })

  it('does not match ordinary clone failures', () => {
    expect(isBenignCloneCheckoutFailure("fatal: repository 'x' not found")).toBe(false)
    expect(isBenignCloneCheckoutFailure('fatal: Authentication failed')).toBe(false)
    expect(isBenignCloneCheckoutFailure('fatal: could not read Username')).toBe(false)
  })
})

describe('cloneRepo and createRepo', () => {
  let dir = ''
  beforeEach(() => {
    dir = tempDir('voxbase-clone-')
  })
  afterEach(() => removeDir(dir))

  // The commits made here need an author on a machine that has none set up.
  const identify = (repo: string) => {
    git(repo, 'config', 'user.email', 't@t')
    git(repo, 'config', 'user.name', 't')
    git(repo, 'config', 'commit.gpgsign', 'false')
  }

  const options = { name: 'origin', description: 'A test', isPrivate: true, publish: false, owner: '', ownerIsOrg: false }

  it('makes a repository with a README and a .gitignore, then clones it', async () => {
    const origin = join(dir, 'origin')
    git(dir, 'init', '-q', '-b', 'main', 'origin')
    identify(origin)
    const made = await createRepo({ ...options, folder: origin, addReadme: true, gitignore: 'node' }, null)
    expect(made.head.branch).toBe('main')
    expect(readText(join(origin, 'README.md'))).toBe('# origin\n\nA test\n')
    expect(readText(join(origin, '.gitignore'))).toContain('node_modules/')
    expect(git(origin, 'log', '--format=%s').trim()).toBe('Initial commit')

    const copy = await cloneRepo(origin, dir, 'copy')
    expect(copy.name).toBe('copy')
    expect(readText(join(dir, 'copy', 'README.md'))).toContain('# origin')
  })

  it('leaves existing files alone and makes no second first commit', async () => {
    const folder = join(dir, 'existing')
    git(dir, 'init', '-q', '-b', 'main', 'existing')
    identify(folder)
    writeText(join(folder, 'README.md'), 'mine\n')
    await createRepo({ ...options, folder, addReadme: true, gitignore: 'none' }, null)
    await createRepo({ ...options, folder, addReadme: true, gitignore: 'none' }, null)
    expect(readText(join(folder, 'README.md'))).toBe('mine\n')
    expect(git(folder, 'rev-list', '--count', 'HEAD').trim()).toBe('1')
  })

  it('refuses a folder that already has something in it', async () => {
    writeText(join(dir, 'busy.txt'), 'x')
    await expect(cloneRepo('https://example.invalid/a.git', join(dir, '..'), dir.split(/[\\/]/).pop() ?? '')).rejects.toThrow(/isn't empty/)
    await expect(cloneRepo('', dir, 'x')).rejects.toThrow(/URL/)
  })
})
