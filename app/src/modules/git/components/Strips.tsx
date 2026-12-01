import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { confirm } from '../../../shell/store'
import { shortHash } from '../lib/format'
import { useGit } from '../store'

/** Shown for as long as a merge or a rebase is unfinished. */
export function MergeStrip() {
  const { mergeState, busy, setView, abortMerge, continueMerge } = useGit(
    useShallow((s) => ({
      mergeState: s.mergeState,
      busy: s.busy,
      setView: s.setView,
      abortMerge: s.abortMerge,
      continueMerge: s.continueMerge
    }))
  )
  if (!mergeState?.inProgress) return null
  const left = mergeState.conflicted.length
  const verb = mergeState.kind === 'rebase' ? 'rebase' : 'merge'

  return (
    <div className="git-strip">
      <Icon name="alert" size={15} />
      <span>
        {mergeState.source ? `The ${verb} of ${mergeState.source} is unfinished. ` : `A ${verb} is unfinished. `}
        {left > 0
          ? `${left} file${left === 1 ? ' has' : 's have'} conflicts to resolve.`
          : mergeState.kind === 'rebase'
            ? 'Nothing is in conflict: amend the commit if it stopped for that, then carry on.'
            : 'The conflicts are resolved; it can be finished.'}
      </span>
      <div className="bar-spacer" />
      {left > 0 && (
        <button className="btn btn-sm" onClick={() => setView('conflicts')}>
          Resolve conflicts
        </button>
      )}
      <button className="btn btn-sm" disabled={!!busy} onClick={abortMerge}>
        Abort {verb}
      </button>
      {/* Continue re-checks the state, so it works after resolving in another program. */}
      <button className="btn btn-sm btn-primary" disabled={!!busy} onClick={continueMerge}>
        {left > 0 ? `Continue ${verb}` : `Finish ${verb}`}
      </button>
    </div>
  )
}

/**
 * Detached HEAD is the one state where committing quietly loses work, so say so
 * plainly and keep the way out one click away.
 */
export function DetachedStrip() {
  const { head, refs, branchHere, checkout } = useGit(
    useShallow((s) => ({ head: s.repo?.head, refs: s.refs, branchHere: s.branchHere, checkout: s.checkout }))
  )

  const home = useMemo(() => {
    const local = refs.filter((ref) => ref.type === 'localBranch')
    return local.find((ref) => ref.name === 'main') ?? local.find((ref) => ref.name === 'master') ?? local[0] ?? null
  }, [refs])

  // A rebase detaches HEAD while it runs; the merge strip already covers that.
  const rebasing = useGit((s) => s.mergeState?.kind === 'rebase')
  if (!head?.detached || !head.hash || rebasing) return null

  const leave = async () => {
    if (!home) return
    const ok = await confirm({
      title: `Go back to ${home.name}?`,
      message: "Commits you made here aren't on a branch yet, and would be left behind. Create a branch here first if you want to keep them.",
      confirm: `Check out ${home.name}`
    })
    if (ok) await checkout(home.name)
  }

  return (
    <div className="git-strip">
      <Icon name="alert" size={15} />
      <span>
        You aren't on a branch: HEAD is detached at <span className="mono">{shortHash(head.hash)}</span>. Commits made here belong to no branch and
        can't be pushed.
      </span>
      <div className="bar-spacer" />
      {home && (
        <button className="btn btn-sm" onClick={leave}>
          Go back to {home.name}
        </button>
      )}
      <button className="btn btn-sm btn-primary" onClick={branchHere}>
        Create branch here
      </button>
    </div>
  )
}
