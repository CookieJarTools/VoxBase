import { useEffect, useMemo, useState } from 'react'
import { Icon } from '../../../shell/Icon'
import { RefText } from '../../../shell/Linked'
import { actionsFor, openRef } from '../../../shell/links'
import { fail, menuAt } from '../../../shell/store'
import * as diffs from '../git/diff'
import { joinPath } from '../git/exec'
import { blameFile, branchesContaining } from '../git/filehistory'
import { parseBlame, type BlameLine } from '../lib/blame-parse'
import { avatarHue, initials, relativeTime, shortHash } from '../lib/format'
import { commitRef } from '../links'
import { useGit } from '../store'
import type { Commit, FileDiff } from '../types'
import { DiffBody } from './DiffView'
import { Dialog } from './Dialog'

/** Every commit that changed one file, and who last touched each of its lines. */
export function FileHistory({ file, commits }: { file: string; commits: Commit[] }) {
  const repoPath = useGit((s) => s.repo?.path ?? '')
  const diffMode = useGit((s) => s.diffMode)
  const { closeDialog, focusCommit, copy } = useGit.getState()
  const [tab, setTab] = useState<'history' | 'blame'>('history')
  const [selected, setSelected] = useState<string | null>(commits[0]?.hash ?? null)
  const [diff, setDiff] = useState<FileDiff | null>(null)
  const [branches, setBranches] = useState<string[]>([])
  const [blame, setBlame] = useState<BlameLine[] | null>(null)
  const absolute = joinPath(repoPath, file)

  useEffect(() => {
    if (!selected || !repoPath) return
    let cancelled = false
    setDiff(null)
    setBranches([])
    diffs
      .commitFileDiff(repoPath, selected, file)
      .then((result) => !cancelled && setDiff(result))
      .catch(fail)
    branchesContaining(repoPath, selected)
      .then((list) => !cancelled && setBranches(list))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [selected, repoPath, file])

  // Blame is read the first time its tab is opened.
  useEffect(() => {
    if (tab !== 'blame' || blame || !repoPath) return
    let cancelled = false
    blameFile(repoPath, file)
      .then((raw) => !cancelled && setBlame(parseBlame(raw)))
      .catch(fail)
    return () => {
      cancelled = true
    }
  }, [tab, blame, repoPath, file])

  const commit = useMemo(() => commits.find((item) => item.hash === selected) ?? null, [commits, selected])

  const jump = (hash: string) => {
    closeDialog()
    focusCommit(hash)
  }

  const commitMenu = (hash: string, subject: string) => [
    { label: 'Show in History', icon: 'graph' as const, run: () => jump(hash) },
    { label: 'Copy hash', icon: 'copy' as const, run: () => copy(hash, 'hash') },
    { label: 'Copy message', icon: 'copy' as const, run: () => copy(subject, 'message') },
    ...actionsFor(commitRef(repoPath, hash))
  ]

  return (
    <Dialog
      icon="clock"
      wide
      title={<span className="mono git-fh-path">{file}</span>}
      onClose={closeDialog}
      foot={
        <>
          <div className="segmented">
            <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>
              History <span className="count">{commits.length}</span>
            </button>
            <button className={tab === 'blame' ? 'on' : ''} onClick={() => setTab('blame')}>
              Blame
            </button>
          </div>
          <div className="spacer" />
          <button className="btn" onClick={(event) => menuAt(event, [{ label: 'Copy path', icon: 'copy', run: () => copy(file, 'path') }, ...actionsFor(`file:${absolute}`)])}>
            <Icon name="more" size={14} />
            More
          </button>
          <button
            className="btn"
            onClick={() => {
              closeDialog()
              void openRef(`file:${absolute}`)
            }}
          >
            <Icon name="code" size={14} />
            Open in Code
          </button>
        </>
      }
    >
      {tab === 'history' ? (
        <div className="git-fh-body">
          <div className="git-fh-list scroll">
            {commits.map((item) => (
              <button
                key={item.hash}
                className={`git-fh-commit ${selected === item.hash ? 'active' : ''}`}
                onClick={() => setSelected(item.hash)}
                onContextMenu={(event) => menuAt(event, commitMenu(item.hash, item.subject))}
              >
                <span className="git-avatar" style={{ ['--h' as string]: avatarHue(item.authorEmail || item.authorName) }}>
                  {initials(item.authorName)}
                </span>
                <span className="git-fh-text">
                  <span className="git-fh-subject">{item.subject}</span>
                  <span className="git-fh-meta">
                    {item.authorName} · <span className="mono">{shortHash(item.hash)}</span> · {relativeTime(item.timestamp)}
                  </span>
                </span>
              </button>
            ))}
            {commits.length === 0 && <div className="git-hint">No commit has changed this file yet.</div>}
          </div>

          <div className="git-fh-detail">
            {commit ? (
              <>
                <div className="git-fh-head">
                  <div className="git-detail-subject">
                    <RefText text={commit.subject} />
                  </div>
                  <div className="git-detail-meta">
                    <span>{commit.authorName}</span>
                    <span>{relativeTime(commit.timestamp)}</span>
                    <button className="git-hash" title="Show this commit in History" onClick={() => jump(commit.hash)}>
                      {shortHash(commit.hash)}
                    </button>
                  </div>
                  {branches.length > 0 && (
                    <div className="git-fh-branches">
                      <span>In</span>
                      {branches.slice(0, 8).map((branch) => (
                        <span key={branch} className="chip">
                          {branch}
                        </span>
                      ))}
                      {branches.length > 8 && <span>and {branches.length - 8} more</span>}
                    </div>
                  )}
                </div>
                <div className="scroll git-fh-diff">
                  <DiffBody diff={diff} mode={diffMode} empty="This commit didn't change the file's text." />
                </div>
              </>
            ) : (
              <div className="git-hint">Select a commit.</div>
            )}
          </div>
        </div>
      ) : (
        <div className="git-fh-body">
          {!blame ? (
            <div className="git-hint">Loading blame…</div>
          ) : blame.length === 0 ? (
            <div className="git-hint">There is no blame for this file: it may be new, or binary.</div>
          ) : (
            <div className="git-blame scroll mono">
              {blame.map((line, index) => (
                <div key={index} className={`git-blame-line ${line.startsGroup ? 'group' : ''}`}>
                  {line.startsGroup ? (
                    <button className="git-blame-gutter" onClick={() => jump(line.hash)} onContextMenu={(event) => menuAt(event, commitMenu(line.hash, line.summary))} title="Show this commit in History">
                      <span className="git-blame-hash">{shortHash(line.hash)}</span>
                      <span className="git-blame-author">{line.author}</span>
                    </button>
                  ) : (
                    <span className="git-blame-gutter" />
                  )}
                  <span className="git-blame-summary">{line.startsGroup && <RefText text={line.summary} />}</span>
                  <span className="git-blame-no">{index + 1}</span>
                  <span className="git-blame-code">{line.line || ' '}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}
