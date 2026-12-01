import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { actionsFor, openRef } from '../../../shell/links'
import { fail, menuAt, type MenuEntry } from '../../../shell/store'
import { readConflictFile } from '../git/conflicts'
import { joinPath } from '../git/exec'
import { assembleLines, conflictCount, parseConflicts, type ConflictChoice, type Segment } from '../lib/conflict-parse'
import { useGit } from '../store'
import { FileMark } from './FileMark'
import { Resizer, useSize } from './Resizer'

const PICKS: { id: ConflictChoice; label: string }[] = [
  { id: 'ours', label: 'Use ours' },
  { id: 'theirs', label: 'Use theirs' },
  { id: 'both', label: 'Keep both' }
]

/** Resolves the conflicts of a merge or a rebase, one chunk at a time. */
export function Conflicts() {
  const git = useGit(useShallow((s) => ({ repoPath: s.repo?.path ?? '', mergeState: s.mergeState, busy: s.busy })))
  const { resolveConflictFile, useConflictSide: takeSide, setView, copy } = useGit.getState()
  const listW = useSize('conflictsListW', 280)

  const conflicted = git.mergeState?.conflicted ?? []
  const [picked, setPicked] = useState<string | null>(null)
  const [segments, setSegments] = useState<Segment[]>([])
  const [choices, setChoices] = useState<ConflictChoice[]>([])
  const [loaded, setLoaded] = useState(false)
  // Null while the chunk picker is in use; the text once it is being edited by hand.
  const [edited, setEdited] = useState<string | null>(null)
  const [at, setAt] = useState(0)
  const blocksRef = useRef<HTMLDivElement>(null)

  // Whatever is selected has to be a file that still has conflicts.
  const selected = conflicted.some((file) => file.path === picked) ? picked : (conflicted[0]?.path ?? null)

  useEffect(() => {
    setLoaded(false)
    setEdited(null)
    setAt(0)
    if (!selected || !git.repoPath) return
    let cancelled = false
    readConflictFile(git.repoPath, selected)
      .then((text) => {
        if (cancelled) return
        const parsed = parseConflicts(text)
        setSegments(parsed)
        setChoices(Array(conflictCount(parsed)).fill('ours'))
        setLoaded(true)
      })
      .catch(fail)
    return () => {
      cancelled = true
    }
  }, [selected, git.repoPath])

  const blocks = useMemo(() => segments.filter((segment) => segment.type === 'conflict'), [segments])
  const previewLines = useMemo(() => assembleLines(segments, choices), [segments, choices])
  const preview = useMemo(() => previewLines.map((line) => line.text).join('\n'), [previewLines])

  if (!git.mergeState) {
    return (
      <div className="empty">
        <Icon className="empty-art" name="merge" size={30} strokeWidth={1.4} />
        <h2>Nothing to resolve</h2>
        <p>No merge or rebase is under way. Conflicts show up here when one stops on them.</p>
        <div className="empty-actions">
          <button className="btn" onClick={() => setView('history')}>
            Go to History
          </button>
        </div>
      </div>
    )
  }

  const verb = git.mergeState.kind === 'rebase' ? 'rebase' : 'merge'
  // In a rebase the sides are swapped: "ours" is the branch being rebased onto.
  const oursLabel = verb === 'rebase' ? 'Ours (the base being rebased onto)' : 'Ours (this branch)'
  const theirsLabel = verb === 'rebase' ? 'Theirs (your commit being replayed)' : 'Theirs (incoming)'
  const absolute = selected ? joinPath(git.repoPath, selected) : ''

  const step = (delta: number) => {
    const next = Math.min(blocks.length - 1, Math.max(0, at + delta))
    setAt(next)
    blocksRef.current?.querySelector(`[data-chunk="${next}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  const choose = (index: number, choice: ConflictChoice) => {
    setChoices((current) => current.map((value, i) => (i === index ? choice : value)))
    setAt(index)
  }

  const fileMenu = (file: string): MenuEntry[] => [
    { label: 'Take ours for the whole file', icon: 'check', run: () => takeSide(file, 'ours') },
    { label: 'Take theirs for the whole file', icon: 'check', run: () => takeSide(file, 'theirs') },
    'divider',
    { label: 'Copy path', icon: 'copy', run: () => copy(file, 'path') },
    ...actionsFor(`file:${joinPath(git.repoPath, file)}`)
  ]

  const markResolved = () => selected && resolveConflictFile(selected, edited ?? preview)

  return (
    <div className="git-split">
      <div className="git-side" style={{ width: listW }}>
        <div className="git-section-head">
          <span>Conflicted files</span>
          <span className="git-count">{conflicted.length}</span>
        </div>
        <div className="git-files scroll">
          {conflicted.map((file) => (
            <button key={file.path} className={`git-file ${selected === file.path ? 'active' : ''}`} onClick={() => setPicked(file.path)} onContextMenu={(event) => menuAt(event, fileMenu(file.path))} title={file.path}>
              <FileMark type="conflicted" />
              <span className="git-file-path">{file.path}</span>
            </button>
          ))}
          {conflicted.length === 0 && <div className="git-hint">Every conflict is resolved. Finish the {verb} from the strip above.</div>}
        </div>
      </div>

      <Resizer axis="x" sizeKey="conflictsListW" def={280} min={200} max={520} dir={1} />

      <div className="git-pane git-cf">
        {!selected ? (
          <div className="git-hint">{conflicted.length === 0 ? `Nothing left to resolve in this ${verb}.` : 'Select a file to resolve its conflicts.'}</div>
        ) : !loaded ? (
          <div className="git-hint">Reading the file…</div>
        ) : (
          <>
            <div className="git-diff-bar">
              <span className="git-diff-path" title={selected}>
                {selected}
              </span>
              {edited !== null && <span className="chip chip-warn">editing by hand</span>}
              <div className="bar-spacer" />
              {edited === null && blocks.length > 0 && (
                <>
                  <span className="git-cf-pos">
                    Conflict {at + 1} of {blocks.length}
                  </span>
                  <button className="icon-btn" disabled={at === 0} onClick={() => step(-1)} title="Previous conflict">
                    <Icon name="arrowUp" size={14} />
                  </button>
                  <button className="icon-btn" disabled={at >= blocks.length - 1} onClick={() => step(1)} title="Next conflict">
                    <Icon name="arrowDown" size={14} />
                  </button>
                  <div className="segmented" title="Choose one side for every conflict in the file">
                    <button onClick={() => setChoices(choices.map(() => 'ours'))}>All ours</button>
                    <button onClick={() => setChoices(choices.map(() => 'theirs'))}>All theirs</button>
                  </div>
                </>
              )}
              {edited === null ? (
                blocks.length > 0 && (
                  <button className="btn btn-sm btn-ghost" onClick={() => setEdited(preview)} title="Edit the merged result by hand">
                    <Icon name="edit" size={13} />
                    Edit by hand
                  </button>
                )
              ) : (
                <button className="btn btn-sm btn-ghost" onClick={() => setEdited(null)} title="Throw the hand edits away">
                  Back to the chunks
                </button>
              )}
              <button className="btn btn-sm btn-ghost" onClick={() => void openRef(`file:${absolute}`)} title="Open the file, markers and all, in the Code module">
                <Icon name="code" size={13} />
                Open in Code
              </button>
            </div>

            {blocks.length === 0 ? (
              <div className="git-cf-whole">
                <p>This file has no conflict markers to pick from: it may be binary, or deleted on one side. Take one side whole.</p>
                <div className="empty-actions">
                  <button className="btn" onClick={() => takeSide(selected, 'ours')}>
                    {oursLabel}
                  </button>
                  <button className="btn" onClick={() => takeSide(selected, 'theirs')}>
                    {theirsLabel}
                  </button>
                </div>
              </div>
            ) : edited !== null ? (
              <textarea className="git-cf-editor mono" value={edited} spellCheck={false} aria-label="Merged result" onChange={(event) => setEdited(event.target.value)} />
            ) : (
              <>
                <div className="git-cf-blocks scroll" ref={blocksRef}>
                  {blocks.map((segment, index) => {
                    if (segment.type !== 'conflict') return null
                    const choice = choices[index]
                    return (
                      <div key={index} data-chunk={index} className={`git-cf-block ${at === index ? 'current' : ''}`} onClick={() => setAt(index)}>
                        <div className="git-cf-block-head">
                          <span>Conflict {index + 1}</span>
                          <div className="segmented">
                            {PICKS.map((pick) => (
                              <button key={pick.id} className={choice === pick.id ? 'on' : ''} onClick={() => choose(index, pick.id)}>
                                {pick.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="git-cf-sides mono">
                          <div className={`git-cf-side ours ${choice === 'theirs' ? 'off' : ''}`}>
                            <div className="git-cf-side-label">{oursLabel}</div>
                            {segment.ours.map((line, i) => (
                              <div key={i}>{line || ' '}</div>
                            ))}
                          </div>
                          <div className={`git-cf-side theirs ${choice === 'ours' ? 'off' : ''}`}>
                            <div className="git-cf-side-label">{theirsLabel}</div>
                            {segment.theirs.map((line, i) => (
                              <div key={i}>{line || ' '}</div>
                            ))}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="git-section-head">
                  <span>Result</span>
                  <div className="bar-spacer" />
                  <span className="git-cf-key ours">from ours</span>
                  <span className="git-cf-key theirs">from theirs</span>
                </div>
                <div className="git-cf-preview scroll mono">
                  {previewLines.map((line, index) => (
                    <div key={index} className={line.origin}>
                      {line.text || ' '}
                    </div>
                  ))}
                </div>
              </>
            )}

            {blocks.length > 0 && (
              <div className="git-cf-foot">
                <span>Marking the file resolved writes the result and stages it.</span>
                <div className="bar-spacer" />
                <button className="btn btn-primary" disabled={!!git.busy} onClick={markResolved}>
                  <Icon name="check" size={14} />
                  Mark resolved
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
