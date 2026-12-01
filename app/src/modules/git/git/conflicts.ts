import type { MergeState } from '../types'
import { gitExec, gitOrThrow, isAbsolutePath, joinPath, pathsExist, readFileIn, writeFileIn } from './exec'
import { repoRoot, workingStatus } from './repo'

async function gitDir(cwd: string): Promise<string> {
  const out = (await gitExec(cwd, ['rev-parse', '--git-dir'], undefined, { silent: true })).stdout.trim()
  if (!out) return joinPath(cwd, '.git')
  return isAbsolutePath(out) ? out : joinPath(cwd, out)
}

/** Detect an in-progress merge / squash / rebase and its conflicted files. */
export async function mergeState(cwd: string): Promise<MergeState> {
  const gd = await gitDir(cwd)
  const status = await workingStatus(cwd)
  const conflicted = status.conflicted

  const [rebaseMerge, rebaseApply, merging] = await pathsExist([
    joinPath(gd, 'rebase-merge'),
    joinPath(gd, 'rebase-apply'),
    joinPath(gd, 'MERGE_HEAD')
  ])
  const rebasing = rebaseMerge || rebaseApply

  let kind: MergeState['kind'] = 'none'
  if (rebasing) kind = 'rebase'
  else if (merging) kind = 'merge'
  else if (conflicted.length > 0) kind = 'squash' // squash leaves no MERGE_HEAD

  let source: string | null = null
  try {
    if (merging) {
      const short = await gitExec(cwd, ['name-rev', '--name-only', 'MERGE_HEAD'], undefined, { silent: true })
      source = short.stdout.trim() || null
    } else if (rebasing) {
      const onto = await readFileIn(gd, 'rebase-merge/head-name')
      source = onto ? onto.trim().replace('refs/heads/', '') : null
    }
  } catch {
    /* best effort */
  }

  return { inProgress: kind !== 'none', kind, source, conflicted }
}

/** Raw working-tree content of a conflicted file (with markers), for the parser. */
export async function readConflictFile(cwd: string, file: string): Promise<string> {
  const root = await repoRoot(cwd)
  return (await readFileIn(root, file)) ?? ''
}

/** Write resolved content and stage the file. */
export async function writeResolved(cwd: string, file: string, content: string): Promise<void> {
  const root = await repoRoot(cwd)
  await writeFileIn(root, file, content)
  await gitOrThrow(cwd, ['add', '--', file])
}

/** Whole-file shortcut: take our side or their side, then stage. */
export async function resolveSide(cwd: string, file: string, side: 'ours' | 'theirs'): Promise<void> {
  await gitOrThrow(cwd, ['checkout', `--${side}`, '--', file])
  await gitOrThrow(cwd, ['add', '--', file])
}

/** Finish the in-progress operation once conflicts are resolved. */
export async function mergeContinue(cwd: string): Promise<MergeState> {
  const state = await mergeState(cwd)
  if (state.kind === 'rebase') {
    const res = await gitExec(cwd, ['-c', 'core.editor=true', 'rebase', '--continue'])
    if (res.code !== 0) {
      // Stopping at the next commit that conflicts is not a failure: the resolver carries on from there.
      const next = await mergeState(cwd)
      if (next.inProgress && next.conflicted.length > 0) return next
      throw new Error(res.stderr.trim() || "The rebase couldn't continue.")
    }
  } else {
    const commit = await gitExec(cwd, ['commit', '--no-edit'])
    if (commit.code !== 0) {
      await gitOrThrow(cwd, ['commit', '-m', 'Merge'])
    }
  }
  return mergeState(cwd)
}

/** Back out of the in-progress operation. */
export async function mergeAbort(cwd: string): Promise<void> {
  const gd = await gitDir(cwd)
  const rebasing = await pathsExist([joinPath(gd, 'rebase-merge'), joinPath(gd, 'rebase-apply')])
  if (rebasing.some(Boolean)) {
    await gitOrThrow(cwd, ['rebase', '--abort'])
  } else {
    // Works for both a conflicted merge (MERGE_HEAD present) and a conflicted squash.
    await gitOrThrow(cwd, ['reset', '--merge'])
  }
}
