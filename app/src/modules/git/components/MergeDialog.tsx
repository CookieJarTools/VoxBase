import { useState } from 'react'
import { useGit } from '../store'
import type { MergeStrategy } from '../types'
import { Dialog } from './Dialog'

interface Choice {
  key: MergeStrategy
  title: string
  describe: (source: string, current: string) => string
}

const CHOICES: Choice[] = [
  { key: 'merge', title: 'Merge commit', describe: (source, current) => `Combine ${source} into ${current} and record it with a merge commit.` },
  { key: 'ff', title: 'Fast-forward when possible', describe: (_source, current) => `Move ${current} straight forward if it can; otherwise make a merge commit.` },
  { key: 'squash', title: 'Squash', describe: (source) => `Combine all of ${source}'s changes into a single new commit.` },
  { key: 'rebase', title: 'Rebase', describe: (source, current) => `Replay ${current}'s commits on top of ${source} for a straight-line history.` }
]

/** Asks how `source` should be brought into the current branch. */
export function MergeDialog({ source }: { source: string }) {
  const current = useGit((s) => s.repo?.head.branch ?? 'the current branch')
  const busy = useGit((s) => !!s.busy)
  const { closeDialog, mergeInto } = useGit.getState()
  const [strategy, setStrategy] = useState<MergeStrategy>('merge')
  const chosen = CHOICES.find((choice) => choice.key === strategy) ?? CHOICES[0]

  return (
    <Dialog
      icon="merge"
      title={
        <>
          Merge <span className="mono">{source}</span> into <span className="mono">{current}</span>
        </>
      }
      onClose={closeDialog}
      foot={
        <>
          <span className="git-dialog-summary">{chosen.describe(source, current)}</span>
          <button className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={() => mergeInto(source, strategy)} autoFocus>
            {strategy === 'rebase' ? 'Rebase' : 'Merge'}
          </button>
        </>
      }
    >
      <div className="dialog-body git-choices" role="radiogroup" aria-label="How to merge">
        {CHOICES.map((choice) => (
          <button key={choice.key} className={`git-choice ${strategy === choice.key ? 'on' : ''}`} role="radio" aria-checked={strategy === choice.key} onClick={() => setStrategy(choice.key)}>
            <span className="git-radio" />
            <span className="git-choice-text">
              <span className="git-choice-title">{choice.title}</span>
              <span className="git-choice-desc">{choice.describe(source, current)}</span>
            </span>
          </button>
        ))}
      </div>
    </Dialog>
  )
}
