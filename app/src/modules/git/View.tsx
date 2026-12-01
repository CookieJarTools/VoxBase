import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useShell } from '../../shell/store'
import { Bar } from './components/Bar'
import { CommitDetail } from './components/CommitDetail'
import { CloneDialog } from './components/CloneDialog'
import { CommitGraph } from './components/CommitGraph'
import { Conflicts } from './components/Conflicts'
import { DiffView } from './components/DiffView'
import { FileHistory } from './components/FileHistory'
import { GitFriend } from './components/GitFriend'
import { Lfs } from './components/Lfs'
import { MergeDialog } from './components/MergeDialog'
import { NewRepoDialog } from './components/NewRepoDialog'
import { OpLog } from './components/OpLog'
import { Rebase } from './components/Rebase'
import { Resizer, useSize } from './components/Resizer'
import { RewordDialog } from './components/RewordDialog'
import { StagingPanel } from './components/StagingPanel'
import { Stashes } from './components/Stashes'
import { DetachedStrip, MergeStrip } from './components/Strips'
import { Studio } from './components/Studio'
import { Welcome } from './components/Welcome'
import { AddWorktreeDialog, Worktrees } from './components/Worktrees'
import { useGit, type View as Screen } from './store'

function History() {
  const hasFile = useGit((s) => !!s.selectedFile)
  const rightW = useSize('historyRightW', 460)
  const detailH = useSize('historyDetailH', 260)
  return (
    <div className="git-split">
      <div className="git-pane">
        <CommitGraph />
      </div>
      <Resizer axis="x" sizeKey="historyRightW" def={460} min={320} max={900} dir={-1} />
      <div className="git-side" style={{ width: rightW }}>
        <div className="git-side-top" style={hasFile ? { height: detailH, flex: 'none' } : undefined}>
          <CommitDetail />
        </div>
        {hasFile && (
          <>
            <Resizer axis="y" sizeKey="historyDetailH" def={260} min={120} max={600} dir={1} />
            <div className="git-pane">
              <DiffView />
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function Changes() {
  const leftW = useSize('changesLeftW', 340)
  return (
    <div className="git-split">
      <div className="git-side" style={{ width: leftW }}>
        <StagingPanel />
      </div>
      <Resizer axis="x" sizeKey="changesLeftW" def={340} min={260} max={560} dir={1} />
      <div className="git-pane">
        <DiffView />
      </div>
    </div>
  )
}

function screen(view: Screen) {
  switch (view) {
    case 'history':
      return <History />
    case 'changes':
      return <Changes />
    case 'stashes':
      return <Stashes />
    case 'rebase':
      return <Rebase />
    case 'worktrees':
      return <Worktrees />
    case 'lfs':
      return <Lfs />
    case 'conflicts':
      return <Conflicts />
  }
}

/** The module's own dialogs. Each is mounted afresh, so it starts from a clean form. */
function Dialogs() {
  const dialog = useGit((s) => s.dialog)
  switch (dialog?.kind) {
    case 'merge':
      return <MergeDialog source={dialog.source} />
    case 'clone':
      return <CloneDialog />
    case 'newRepo':
      return <NewRepoDialog />
    case 'worktree':
      return <AddWorktreeDialog />
    case 'fileHistory':
      return <FileHistory key={dialog.file} file={dialog.file} commits={dialog.commits} />
    case 'reword':
      return <RewordDialog hash={dialog.hash} message={dialog.message} isHead={dialog.isHead} />
    default:
      return null
  }
}

export function View() {
  const { hasRepo, hasTabs, view, minimal } = useGit(
    useShallow((s) => ({ hasRepo: !!s.repo, hasTabs: s.openRepos.length > 0 || s.workspaces.length > 1, view: s.view, minimal: s.noobMode }))
  )
  const front = useShell((s) => s.module === 'git')

  useEffect(() => void useGit.getState().init(), [])

  // Files change behind the module's back: in the editor, in a terminal, in another program.
  useEffect(() => {
    if (!front) return
    const look = () => {
      // The settings first: CrumbTree may have saved its own since, and they are one file.
      void useGit.getState().syncSettings()
      void useGit.getState().refresh()
    }
    look()
    const onFocus = look
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [front])

  return (
    <div className="git-root">
      {(hasRepo || hasTabs) && <Bar />}
      {hasRepo ? (
        <>
          <MergeStrip />
          <DetachedStrip />
          {minimal ? <Studio /> : screen(view)}
        </>
      ) : (
        <Welcome />
      )}
      <OpLog />
      {front && <Dialogs />}
      <GitFriend />
    </div>
  )
}
