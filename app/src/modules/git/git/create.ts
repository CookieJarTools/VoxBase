import { gitignoreFor } from '../lib/repo-create'
import type { RepoCreateOptions, RepoInfo } from '../types'
import { gitExec, gitOrThrow, joinPath, pathsExist, writeFileIn } from './exec'
import { isRepo, openRepo } from './repo'

/**
 * Create a repository from a folder: git init (if needed), optional README/.gitignore,
 * first commit, then optionally add an SSH remote and push over the user's SSH key.
 * `sshUrl` comes from `gh repo create`. Returns the opened repo.
 */
export async function createRepo(opts: RepoCreateOptions, sshUrl: string | null): Promise<RepoInfo> {
  const path = opts.folder

  if (!(await isRepo(path))) await gitOrThrow(path, ['init', '-b', 'main'])

  const [hasReadme, hasIgnore] = await pathsExist([joinPath(path, 'README.md'), joinPath(path, '.gitignore')])
  if (opts.addReadme && !hasReadme) {
    const body = `# ${opts.name}\n\n${opts.description || ''}\n`.trimEnd() + '\n'
    await writeFileIn(path, 'README.md', body)
  }
  if (opts.gitignore !== 'none' && !hasIgnore) await writeFileIn(path, '.gitignore', gitignoreFor(opts.gitignore))

  // Stage everything and make the first commit (only if there is something to commit).
  await gitOrThrow(path, ['add', '-A'])
  const staged = await gitExec(path, ['diff', '--cached', '--quiet'], undefined, { silent: true })
  if (staged.code !== 0) {
    await gitOrThrow(path, ['commit', '-m', 'Initial commit'])
  } else if ((await gitExec(path, ['rev-parse', '--verify', 'HEAD'], undefined, { silent: true })).code !== 0) {
    // Empty folder: create an empty root commit so the branch exists to push.
    await gitOrThrow(path, ['commit', '--allow-empty', '-m', 'Initial commit'])
  }

  if (opts.publish && sshUrl) {
    const existing = await gitExec(path, ['remote'])
    if (!existing.stdout.split('\n').includes('origin')) await gitOrThrow(path, ['remote', 'add', 'origin', sshUrl])
    else await gitOrThrow(path, ['remote', 'set-url', 'origin', sshUrl])
    // Push over SSH — uses the user's key/agent; no secrets involved.
    const push = await gitExec(path, ['push', '-u', 'origin', 'HEAD'])
    if (push.code !== 0) throw new Error(push.stderr.trim() || 'The repository was created, but the push over SSH failed. Check that your SSH key is set up with GitHub.')
  }

  return openRepo(path)
}
