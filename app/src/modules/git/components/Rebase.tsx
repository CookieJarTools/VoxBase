import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { RefText } from '../../../shell/Linked'
import { actionsFor } from '../../../shell/links'
import { confirm, fail, menuAt } from '../../../shell/store'
import { listBranchCommits, pushedSince } from '../git/rebase'
import { shortHash } from '../lib/format'
import { isNoop, validatePlan, type RebaseAction, type RebaseStep } from '../lib/rebase-todo'
import { commitRef } from '../links'
import { changeCount, useGit } from '../store'
import type { Commit } from '../types'

const ACTIONS: { id: RebaseAction; label: string; hint: string }[] = [
  { id: 'pick', label: 'Pick', hint: 'Keep this commit as it is' },
  { id: 'reword', label: 'Reword', hint: 'Keep the changes, change the message' },
  { id: 'squash', label: 'Squash', hint: 'Merge into the commit above, joining both messages' },
  { id: 'fixup', label: 'Fixup', hint: 'Merge into the commit above, discarding this message' },
  { id: 'edit', label: 'Edit', hint: 'Pause here so you can amend the commit' },
  { id: 'drop', label: 'Drop', hint: 'Remove this commit and its changes' }
]

const MAX = 30

/** Interactive rebase: reorder, squash, reword or drop the branch's newest commits. */
export function Rebase() {
  const git = useGit(useShallow((s) => ({ repoPath: s.repo?.path, headHash: s.repo?.head.hash, dirty: changeCount(s.status) > 0, rebasing: s.mergeState?.kind === 'rebase', busy: s.busy })))
  const { runRebase, setView, copy } = useGit.getState()

  const [count, setCount] = useState(5)
  const [commits, setCommits] = useState<Commit[] | null>(null)
  const [plan, setPlan] = useState<RebaseStep[]>([])
  // The drag source lives in a ref, not state: `drop` must read it synchronously,
  // and a state value would still be the pre-render one inside the handler closure.
  const dragRef = useRef<number | null>(null)
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [overIndex, setOverIndex] = useState<number | null>(null)

  // The branch's newest commits; read again whenever HEAD moves.
  useEffect(() => {
    if (!git.repoPath) return
    let cancelled = false
    listBranchCommits(git.repoPath, MAX)
      .then((list) => !cancelled && setCommits(list))
      .catch((error) => {
        if (cancelled) return
        setCommits([])
        fail(error)
      })
    return () => {
      cancelled = true
    }
  }, [git.repoPath, git.headHash])

  // The commits being edited: the newest `count`, shown oldest-first like git's todo.
  const selected = useMemo(() => (commits ? commits.slice(0, count).reverse() : []), [commits, count])
  const originalOrder = useMemo(() => selected.map((commit) => commit.hash), [selected])
  const resetPlan = useCallback(() => setPlan(selected.map((commit) => ({ hash: commit.hash, subject: commit.subject, action: 'pick' as const }))), [selected])
  useEffect(resetPlan, [resetPlan])

  const byHash = useMemo(() => new Map(selected.map((commit) => [commit.hash, commit])), [selected])

  // The commit the replayed commits land on: the parent of the oldest one.
  const base = selected[0]?.parents[0] ?? null
  const isRoot = selected.length > 0 && selected[0].parents.length === 0
  const hasMerge = selected.some((commit) => commit.parents.length > 1)

  const invalid = plan.length > 0 ? validatePlan(plan) : 'There is nothing to rebase.'
  const noop = isNoop(plan, originalOrder)
  const canRun = !invalid && !noop && !git.dirty && !git.rebasing && !git.busy

  const setAction = (index: number, action: RebaseAction) => setPlan((steps) => steps.map((step, at) => (at === index ? { ...step, action } : step)))
  const setMessage = (index: number, message: string) => setPlan((steps) => steps.map((step, at) => (at === index ? { ...step, message } : step)))
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= plan.length) return
    setPlan((steps) => {
      const next = [...steps]
      const [item] = next.splice(from, 1)
      next.splice(to, 0, item)
      return next
    })
  }

  const endDrag = () => {
    dragRef.current = null
    setDragIndex(null)
    setOverIndex(null)
  }

  const run = async () => {
    if (!canRun || !git.repoPath) return
    const dropped = plan.filter((step) => step.action === 'drop')
    const pushed = await pushedSince(git.repoPath, isRoot ? null : selected[0].hash)
    const lost = [
      dropped.length > 0 ? `${dropped.length === 1 ? 'The dropped commit' : `The ${dropped.length} dropped commits`} and ${dropped.length === 1 ? 'its' : 'their'} changes are removed from the branch (${dropped.map((step) => shortHash(step.hash)).join(', ')}).` : '',
      pushed > 0 ? `${pushed} of these commits ${pushed === 1 ? 'is' : 'are'} already on a remote: the remote's copies will no longer match, and the next push would have to be forced.` : '',
      hasMerge ? 'A merge commit among them is flattened into ordinary commits.' : ''
    ].filter(Boolean)
    const ok = await confirm({
      title: `Rewrite the last ${plan.length} commit${plan.length === 1 ? '' : 's'}?`,
      message: ['The commits are replaced by new ones with new hashes.', ...lost].join(' '),
      confirm: 'Start rebase',
      danger: dropped.length > 0 || pushed > 0
    })
    if (ok) await runRebase(isRoot ? null : base, plan)
  }

  return (
    <div className="git-screen">
      <div className="git-screen-head">
        <div>
          <h2>Interactive rebase</h2>
          <p>Reorder, squash, reword or drop your recent commits. They are applied from top to bottom: drag to reorder.</p>
        </div>
        <div className="git-screen-tools">
          <label className="git-inline-field">
            Last
            <select className="input" value={Math.min(count, commits?.length || 1)} onChange={(event) => setCount(parseInt(event.target.value, 10))} disabled={!commits?.length} aria-label="How many commits">
              {Array.from({ length: Math.min(MAX, commits?.length ?? 0) }, (_, index) => index + 1).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            commits
          </label>
          <button className="btn" onClick={resetPlan} disabled={noop}>
            <Icon name="undo" size={14} />
            Reset
          </button>
          <button className="btn btn-primary" onClick={run} disabled={!canRun}>
            <Icon name={git.busy ? 'spinner' : 'play'} size={13} className={git.busy ? 'spin' : undefined} />
            Start rebase
          </button>
        </div>
      </div>

      {git.rebasing ? (
        <div className="banner">
          <Icon name="alert" size={15} />
          <span>A rebase is already under way. Finish or abort it first, from the strip above.</span>
        </div>
      ) : git.dirty ? (
        <div className="banner">
          <Icon name="alert" size={15} />
          <span>You have uncommitted changes. Commit or stash them before rebasing.</span>
          <button className="btn btn-sm" onClick={() => setView('stashes')}>
            Go to Stashes
          </button>
        </div>
      ) : null}

      {commits === null ? (
        <div className="git-hint">Loading commits…</div>
      ) : (
        <div className="git-rb-list scroll">
          {plan.map((step, index) => {
            const merge = (byHash.get(step.hash)?.parents.length ?? 0) > 1
            return (
              <div
                key={step.hash}
                className={`git-rb-row ${step.action} ${overIndex === index ? 'over' : ''} ${dragIndex === index ? 'dragging' : ''}`}
                draggable
                onDragStart={(event) => {
                  dragRef.current = index
                  setDragIndex(index)
                  event.dataTransfer.effectAllowed = 'move'
                  // Firefox only starts a drag that carries data.
                  event.dataTransfer.setData('text/plain', step.hash)
                }}
                onDragEnd={endDrag}
                onDragOver={(event) => {
                  event.preventDefault()
                  setOverIndex(index)
                }}
                onDrop={(event) => {
                  event.preventDefault()
                  if (dragRef.current !== null) move(dragRef.current, index)
                  endDrag()
                }}
                onContextMenu={(event) =>
                  menuAt(event, [
                    { label: 'Move up', icon: 'arrowUp', run: () => move(index, index - 1) },
                    { label: 'Move down', icon: 'arrowDown', run: () => move(index, index + 1) },
                    'divider',
                    { label: 'Copy hash', icon: 'copy', run: () => copy(step.hash, 'hash') },
                    ...actionsFor(commitRef(git.repoPath ?? '', step.hash))
                  ])
                }
              >
                <span className="git-rb-grip" title="Drag to reorder">
                  <Icon name="grip" size={14} />
                </span>
                <span className="git-rb-index">{index + 1}</span>
                <div className="segmented git-rb-actions">
                  {ACTIONS.map((action) => (
                    <button key={action.id} className={step.action === action.id ? 'on' : ''} title={action.hint} onClick={() => setAction(index, action.id)}>
                      {action.label}
                    </button>
                  ))}
                </div>
                <span className="git-rb-hash mono">{shortHash(step.hash)}</span>
                <span className="git-rb-subject">
                  <RefText text={step.subject || '(no message)'} />
                  {merge && <span className="git-rb-flag"> · merge commit</span>}
                </span>
                {step.action === 'reword' && (
                  <input
                    className="input git-rb-message"
                    autoFocus
                    draggable={false}
                    value={step.message ?? ''}
                    placeholder="New commit message"
                    aria-label="New commit message"
                    onChange={(event) => setMessage(index, event.target.value)}
                    onDragStart={(event) => event.preventDefault()}
                  />
                )}
              </div>
            )
          })}
          {plan.length === 0 && <div className="git-hint">This branch has no commits yet.</div>}
        </div>
      )}

      <div className={`git-screen-foot ${invalid && plan.length > 0 ? 'bad' : ''}`}>
        {invalid
          ? invalid
          : noop
            ? 'No changes yet: reorder a commit or pick an action.'
            : `Rewrites ${plan.length} commit${plan.length === 1 ? '' : 's'}${isRoot ? ', including the root commit' : base ? ` onto ${shortHash(base)}` : ''}.`}
      </div>
    </div>
  )
}
