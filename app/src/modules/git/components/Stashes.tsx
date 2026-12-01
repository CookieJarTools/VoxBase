import { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { fail, menuAt } from '../../../shell/store'
import { stashFileDiff, stashFiles } from '../git/stash'
import { relativeTime } from '../lib/format'
import { changeCount, useGit } from '../store'
import type { FileDiff, FileStatus } from '../types'
import { DiffBody } from './DiffView'
import { FileMark } from './FileMark'
import { Resizer, useSize } from './Resizer'

export function Stashes() {
  const git = useGit(
    useShallow((s) => ({
      path: s.repo?.path,
      stashes: s.stashes,
      status: s.status,
      busy: s.busy,
      diffMode: s.diffMode,
      stashChanges: s.stashChanges,
      applyStash: s.applyStash,
      popStash: s.popStash,
      dropStash: s.dropStash
    }))
  )
  const [selectedRef, setSelectedRef] = useState<string | null>(null)
  const [files, setFiles] = useState<FileStatus[] | null>(null)
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [diff, setDiff] = useState<FileDiff | null>(null)
  const listW = useSize('stashListW', 320)
  const filesW = useSize('stashFilesW', 260)

  // Keep a valid selection as the list changes. Stashes are numbered from the newest, so after one is
  // made or dropped the same name can mean another stash: the list itself is part of what is shown.
  const current = git.stashes.find((stash) => stash.ref === selectedRef) ?? git.stashes[0] ?? null
  const ref = current?.ref ?? null
  const stamp = current?.timestamp

  useEffect(() => {
    setFiles(null)
    setSelectedFile(null)
    setDiff(null)
    if (!ref || !git.path) return
    let cancelled = false
    stashFiles(git.path, ref)
      .then((list) => {
        if (cancelled) return
        setFiles(list)
        setSelectedFile(list[0]?.path ?? null)
      })
      .catch(fail)
    return () => {
      cancelled = true
    }
  }, [ref, stamp, git.path])

  useEffect(() => {
    setDiff(null)
    if (!ref || !selectedFile || !git.path) return
    let cancelled = false
    stashFileDiff(git.path, ref, selectedFile)
      .then((result) => !cancelled && setDiff(result))
      .catch(fail)
    return () => {
      cancelled = true
    }
  }, [ref, stamp, selectedFile, git.path])

  const dirty = changeCount(git.status) > 0
  const busy = !!git.busy

  return (
    <div className="git-split">
      <div className="git-stash-list" style={{ width: listW }}>
        <div className="git-section-head">
          <span>Stashes</span>
          <span className="git-count">{git.stashes.length}</span>
          <div className="bar-spacer" />
          <button
            className="btn btn-sm"
            onClick={() => git.stashChanges()}
            disabled={busy || !dirty}
            title={dirty ? 'Put your changes aside without committing them' : 'There are no changes to stash'}
          >
            <Icon name="plus" size={13} /> Stash changes
          </button>
        </div>
        <div className="scroll">
          {git.stashes.length === 0 && (
            <div className="empty">
              <Icon className="empty-art" name="layers" size={28} strokeWidth={1.4} />
              <h2>No stashes</h2>
              <p>A stash puts your changes aside without committing them, so you can switch branches and bring them back later.</p>
            </div>
          )}
          {git.stashes.map((stash) => (
            <button
              key={stash.ref}
              className={`git-stash ${ref === stash.ref ? 'active' : ''}`}
              onClick={() => setSelectedRef(stash.ref)}
              onContextMenu={(event) =>
                menuAt(event, [
                  { label: 'Apply and keep the stash', icon: 'download', run: () => git.applyStash(stash.ref) },
                  { label: 'Pop: apply and remove', icon: 'check', run: () => git.popStash(stash.ref) },
                  'divider',
                  { label: 'Drop stash', icon: 'trash', danger: true, run: () => git.dropStash(stash.ref) }
                ])
              }
            >
              <span className="git-stash-message">{stash.message}</span>
              <span className="git-stash-meta">
                <span className="mono">{stash.ref}</span>
                {stash.branch && ` · on ${stash.branch}`}
                {stash.timestamp ? ` · ${relativeTime(stash.timestamp)}` : ''}
              </span>
            </button>
          ))}
        </div>
      </div>

      <Resizer axis="x" sizeKey="stashListW" def={320} min={240} max={520} dir={1} />

      {!ref ? (
        <div className="git-pane">
          <div className="git-hint">Select a stash to see what is inside it.</div>
        </div>
      ) : (
        <div className="git-pane">
          <div className="git-diff-bar">
            <span className="git-diff-path">{current?.message}</span>
            <div className="bar-spacer" />
            <button className="btn btn-sm" disabled={busy} onClick={() => git.applyStash(ref)} title="Apply the changes and keep the stash">
              Apply
            </button>
            <button className="btn btn-sm" disabled={busy} onClick={() => git.popStash(ref)} title="Apply the changes and remove the stash">
              Pop
            </button>
            <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => git.dropStash(ref)} title="Delete the stash">
              Drop
            </button>
          </div>
          <div className="git-split">
            <div className="git-files scroll" style={{ width: filesW, flex: 'none' }}>
              {files === null && <div className="git-hint">Loading…</div>}
              {files?.length === 0 && <div className="git-hint">This stash holds no tracked changes.</div>}
              {files?.map((file) => (
                <button key={file.path} className={`git-file ${selectedFile === file.path ? 'active' : ''}`} onClick={() => setSelectedFile(file.path)} title={file.path}>
                  <FileMark type={file.type} />
                  <span className="git-file-path">{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</span>
                </button>
              ))}
            </div>
            <Resizer axis="x" sizeKey="stashFilesW" def={260} min={180} max={480} dir={1} />
            <div className="git-pane">
              {selectedFile ? <DiffBody diff={diff} mode={git.diffMode} empty="No text changes." /> : files && <div className="git-hint">Select a file.</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
