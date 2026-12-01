import { call } from '../../../lib/backend'
import { buildTodo, validatePlan, type RebaseStep } from '../lib/rebase-todo'
import type { Commit, MergeOutcome } from '../types'
import { gitExec, gitOrThrow, type GitExecResult } from './exec'

const NUL = String.fromCharCode(0)
const FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%D', '%s'].join('%x00')

/** Commits on the current branch (HEAD's own ancestry), newest first. */
export async function listBranchCommits(cwd: string, limit = 30): Promise<Commit[]> {
  const out = await gitOrThrow(cwd, ['log', `--pretty=format:${FORMAT}`, `--max-count=${limit}`, 'HEAD'])
  if (!out.trim()) return []
  const commits: Commit[] = []
  for (const line of out.split('\n')) {
    if (!line.trim()) continue
    const [hash, parents, authorName, authorEmail, at, decorate, subject] = line.split(NUL)
    commits.push({
      hash,
      parents: parents ? parents.split(' ').filter(Boolean) : [],
      authorName,
      authorEmail,
      timestamp: parseInt(at, 10) || 0,
      subject: subject ?? '',
      refs: (decorate ?? '')
        .split(',')
        .map((r) => r.trim().replace(/^HEAD -> /, '').replace(/^tag: /, ''))
        .filter(Boolean)
    })
  }
  return commits
}

/**
 * Run an interactive rebase without an editor. The back end writes the todo list built here to a file
 * and points GIT_SEQUENCE_EDITOR at a command that copies it over git's own.
 *
 * `base` is the commit the replayed commits sit on top of; null rebases from the
 * root commit. On conflict the rebase is left IN PROGRESS so the conflict
 * resolver can take over (mergeState already detects `rebase-merge`).
 */
export async function runInteractiveRebase(cwd: string, base: string | null, steps: RebaseStep[]): Promise<MergeOutcome> {
  const invalid = validatePlan(steps)
  if (invalid) throw new Error(invalid)

  const res = await call<GitExecResult>('git.rebase', { cwd, base, todo: buildTodo(steps) })
  if (res.code !== 0) {
    // Conflict → leave it in progress for the resolver.
    const unmerged = await gitExec(cwd, ['ls-files', '--unmerged'], undefined, { silent: true })
    if (unmerged.stdout.trim()) return { ok: false, conflict: true }
    throw new Error(res.stderr.trim() || 'The rebase failed.')
  }
  // An `edit` step exits 0 but leaves the rebase in progress; the caller's
  // refresh picks that up via mergeState and shows the in-progress strip.
  return { ok: true, conflict: false }
}

/**
 * How many commits from `from` (included; null for the whole branch) up to HEAD are also on a remote.
 * Rewriting those leaves the remote with the old ones, and the next push would have to be forced.
 */
export async function pushedSince(cwd: string, from: string | null): Promise<number> {
  const hasParent = from !== null && (await gitExec(cwd, ['rev-parse', '--verify', '--quiet', `${from}^`], undefined, { silent: true })).code === 0
  return pushedIn(cwd, hasParent ? `${from}^..HEAD` : 'HEAD')
}

/** How many commits of a range are also on a remote. */
export async function pushedIn(cwd: string, range: string): Promise<number> {
  const count = async (extra: string[]) => parseInt((await gitExec(cwd, ['rev-list', '--count', range, ...extra], undefined, { silent: true })).stdout.trim(), 10) || 0
  return Math.max(0, (await count([])) - (await count(['--not', '--remotes'])))
}
