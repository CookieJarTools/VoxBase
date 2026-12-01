import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { buildHunkPatch } from '../lib/patch'
import { useGit } from '../store'
import type { DiffHunk, DiffLine, FileDiff } from '../types'

function UnifiedHunk({ hunk }: { hunk: DiffHunk }) {
  return (
    <>
      {hunk.lines.map((line, index) => (
        <div key={index} className={`git-dl ${line.type}`}>
          <span className="git-ln">{line.oldLineNo ?? ''}</span>
          <span className="git-ln">{line.newLineNo ?? ''}</span>
          <span className="git-dc">
            <span className="git-sign">{line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}</span>
            {line.content}
          </span>
        </div>
      ))}
    </>
  )
}

function SplitHunk({ hunk }: { hunk: DiffHunk }) {
  // Pair del/add lines side by side; context spans both columns.
  const rows: { left?: DiffLine; right?: DiffLine }[] = []
  let i = 0
  while (i < hunk.lines.length) {
    const line = hunk.lines[i]
    if (line.type === 'context') {
      rows.push({ left: line, right: line })
      i++
    } else {
      const dels: DiffLine[] = []
      const adds: DiffLine[] = []
      while (i < hunk.lines.length && hunk.lines[i].type === 'del') dels.push(hunk.lines[i++])
      while (i < hunk.lines.length && hunk.lines[i].type === 'add') adds.push(hunk.lines[i++])
      const count = Math.max(dels.length, adds.length)
      for (let k = 0; k < count; k++) rows.push({ left: dels[k], right: adds[k] })
    }
  }
  return (
    <>
      {rows.map((row, index) => (
        <div key={index} className="git-dl-split">
          <span className="git-ln">{row.left?.oldLineNo ?? ''}</span>
          <span className={`git-dc ${row.left ? row.left.type : 'empty'}`}>{row.left?.content ?? ''}</span>
          <span className="git-ln">{row.right?.newLineNo ?? ''}</span>
          <span className={`git-dc ${row.right ? row.right.type : 'empty'}`}>{row.right?.content ?? ''}</span>
        </div>
      ))}
    </>
  )
}

function diffStat(diff: FileDiff): { add: number; del: number } {
  let add = 0
  let del = 0
  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.type === 'add') add++
      else if (line.type === 'del') del++
    }
  }
  return { add, del }
}

/** The hunks of a diff. `action` adds a button to each hunk's header, for staging one hunk at a time. */
export function DiffBody({
  diff,
  mode = 'unified',
  empty = 'No changes to show.',
  action
}: {
  diff: FileDiff | null
  mode?: 'split' | 'unified'
  empty?: string
  action?: { label: string; icon: 'plus' | 'minus'; run: (hunk: DiffHunk) => void }
}) {
  if (!diff) return <div className="git-hint">Loading diff…</div>
  if (diff.binary) return <div className="git-hint">This is a binary file, so there is no text to compare.</div>
  if (diff.hunks.length === 0) return <div className="git-hint">{empty}</div>
  return (
    <div className="git-diff-body">
      {diff.hunks.map((hunk, index) => (
        <div key={index} className="git-hunk">
          <div className="git-hunk-head">
            <span className="git-hunk-info">{hunk.header}</span>
            {action && (
              <button className="btn btn-sm btn-ghost" onClick={() => action.run(hunk)}>
                <Icon name={action.icon} size={12} />
                {action.label}
              </button>
            )}
          </div>
          {mode === 'split' ? <SplitHunk hunk={hunk} /> : <UnifiedHunk hunk={hunk} />}
        </div>
      ))}
    </div>
  )
}

/** The diff of the file selected in History or Changes. */
export function DiffView() {
  const { diff, mode, setMode, selectedFile, status, stagePatch, diffLoading } = useGit(
    useShallow((s) => ({
      diff: s.diff,
      mode: s.diffMode,
      setMode: s.setDiffMode,
      selectedFile: s.selectedFile,
      status: s.status,
      stagePatch: s.stagePatch,
      diffLoading: s.diffLoading
    }))
  )

  const isUntracked = useMemo(() => {
    if (!selectedFile || !status) return false
    return status.unstaged.some((file) => file.path === selectedFile.file && file.type === 'untracked')
  }, [selectedFile, status])

  if (!selectedFile) return <div className="git-hint">Select a file to see its changes.</div>
  if (diffLoading) return <div className="git-hint">Loading diff…</div>
  if (!diff) return <div className="git-hint">There is no diff for this file.</div>

  const stat = diffStat(diff)
  const canStageHunks = !selectedFile.commitHash && !isUntracked
  // For a staged file, applying a hunk in reverse takes it back out of the index.
  const action = canStageHunks
    ? {
        label: selectedFile.staged ? 'Unstage hunk' : 'Stage hunk',
        icon: selectedFile.staged ? ('minus' as const) : ('plus' as const),
        run: (hunk: DiffHunk) => void stagePatch(buildHunkPatch(diff, hunk), selectedFile.staged)
      }
    : undefined

  return (
    <div className="git-diff">
      <div className="git-diff-bar">
        <span className="git-diff-path" title={diff.path}>
          {diff.path}
        </span>
        <span className="git-diff-stat">
          <span className="add">+{stat.add}</span>
          <span className="del">−{stat.del}</span>
        </span>
        <div className="bar-spacer" />
        <div className="segmented">
          <button className={mode === 'split' ? 'on' : ''} onClick={() => setMode('split')}>
            Split
          </button>
          <button className={mode === 'unified' ? 'on' : ''} onClick={() => setMode('unified')}>
            Unified
          </button>
        </div>
      </div>
      <DiffBody diff={diff} mode={mode} action={action} />
    </div>
  )
}
