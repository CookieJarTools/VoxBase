import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { Linked, RefText } from '../../../shell/Linked'
import { actionsFor } from '../../../shell/links'
import { joinPath } from '../git/exec'
import { commitRef } from '../links'
import { menuAt } from '../../../shell/store'
import { avatarHue, initials, relativeTime, shortHash } from '../lib/format'
import { useGit } from '../store'
import { FileMark } from './FileMark'

export function CommitDetail() {
  const repoPath = useGit((s) => s.repo?.path ?? '')
  const openFileHistory = useGit((s) => s.openFileHistory)
  const { selectedHash, commits, commitFiles, selectCommitFile, selectedFile, copy } = useGit(
    useShallow((s) => ({
      selectedHash: s.selectedHash,
      commits: s.commits,
      commitFiles: s.commitFiles,
      selectCommitFile: s.selectCommitFile,
      selectedFile: s.selectedFile,
      copy: s.copy
    }))
  )

  const commit = useMemo(() => commits.find((c) => c.hash === selectedHash) ?? null, [commits, selectedHash])

  if (!commit) {
    return (
      <div className="empty">
        <Icon className="empty-art" name="commit" size={28} strokeWidth={1.4} />
        <p>Select a commit to see what it changed.</p>
      </div>
    )
  }

  return (
    <div className="git-detail">
      <div className="git-detail-head">
        <div className="git-detail-subject">
          <RefText text={commit.subject} />
        </div>
        <div className="git-detail-meta">
          <span className="git-avatar" style={{ ['--h' as string]: avatarHue(commit.authorEmail || commit.authorName) }}>
            {initials(commit.authorName)}
          </span>
          <span className="git-detail-author" title={commit.authorEmail}>
            {commit.authorName}
          </span>
          <span>{relativeTime(commit.timestamp)}</span>
          <button className="git-hash" title="Copy the full hash" onClick={() => copy(commit.hash, 'hash')}>
            {shortHash(commit.hash)}
          </button>
        </div>
        {commit.parents.length > 1 && (
          <div className="git-detail-merge">
            <Icon name="merge" size={13} /> Merge of {commit.parents.length} parents
          </div>
        )}
      </div>

      <div className="git-section-head">
        <span>Changed files</span>
        <span className="git-count">{commitFiles.length}</span>
      </div>
      <div className="git-files scroll">
        {commitFiles.map((file) => (
          <button
            key={file.path}
            className={`git-file ${selectedFile?.file === file.path && selectedFile.commitHash === commit.hash ? 'active' : ''}`}
            onClick={() => selectCommitFile(file.path, commit.hash)}
            onContextMenu={(event) => menuAt(event, [{ label: 'View file history', icon: 'clock', run: () => openFileHistory(file.path) }, { label: 'Copy path', icon: 'copy', run: () => copy(file.path, 'path') }, ...actionsFor(`file:${joinPath(repoPath, file.path)}`)])}
            title={file.path}
          >
            <FileMark type={file.type} />
            <span className="git-file-path">{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</span>
          </button>
        ))}
        {commitFiles.length === 0 && <div className="git-hint">This commit changed no files.</div>}
      </div>
      <div className="git-detail-links">
        <Linked of={commitRef(repoPath, commit.hash)} />
      </div>
    </div>
  )
}
