import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { actionsFor } from '../../../shell/links'
import { menuAt, type MenuEntry } from '../../../shell/store'
import { baseName, dirName, joinPath } from '../git/exec'
import { useGit } from '../store'
import type { Worktree } from '../types'
import { Dialog } from './Dialog'

function folderNameFor(branch: string): string {
  return branch.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '')
}

/** Creates a worktree from an existing or a new branch. */
export function AddWorktreeDialog() {
  const git = useGit(useShallow((s) => ({ repoPath: s.repo?.path ?? '', refs: s.refs, worktrees: s.worktrees, busy: s.busy })))
  const { closeDialog, pickFolder, addWorktree } = useGit.getState()

  const localBranches = useMemo(() => git.refs.filter((ref) => ref.type === 'localBranch').map((ref) => ref.name), [git.refs])
  // A branch that is checked out in one worktree can't be checked out in another.
  const available = useMemo(() => {
    const used = new Set(git.worktrees.map((tree) => tree.branch))
    return localBranches.filter((branch) => !used.has(branch))
  }, [localBranches, git.worktrees])

  const [mode, setMode] = useState<'existing' | 'new'>(available.length > 0 ? 'existing' : 'new')
  const [existing, setExisting] = useState(available[0] ?? '')
  const [newBranch, setNewBranch] = useState('')
  const [base, setBase] = useState('HEAD')
  const [dir, setDir] = useState(dirName(git.repoPath))
  const [name, setName] = useState('')
  const [nameEdited, setNameEdited] = useState(false)

  const branch = mode === 'existing' ? existing : newBranch.trim()

  // The folder is named after the branch until you name it yourself.
  useEffect(() => {
    if (!nameEdited) setName(branch ? `${baseName(git.repoPath)}-${folderNameFor(branch)}` : '')
  }, [branch, nameEdited, git.repoPath])

  const target = dir && name ? joinPath(dir, name) : ''
  const canCreate = !!branch && !!target && !git.busy

  const create = async () => {
    if (canCreate && (await addWorktree(target, branch, mode === 'new', mode === 'new' ? base : undefined))) closeDialog()
  }

  return (
    <Dialog
      icon="worktree"
      title="New worktree"
      onClose={closeDialog}
      foot={
        <>
          <span className="git-dialog-summary mono">{target ? `→ ${target}` : 'Pick a branch and a folder.'}</span>
          <button className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!canCreate} onClick={create}>
            Create worktree
          </button>
        </>
      }
    >
      <div className="dialog-body git-form">
        <div className="field">
          <span className="label">Branch</span>
          <div className="segmented">
            <button className={mode === 'existing' ? 'on' : ''} disabled={available.length === 0} onClick={() => setMode('existing')}>
              Existing branch
            </button>
            <button className={mode === 'new' ? 'on' : ''} onClick={() => setMode('new')}>
              New branch
            </button>
          </div>
          {available.length === 0 && <span className="git-field-hint">Every local branch is already checked out in a worktree.</span>}
        </div>

        {mode === 'existing' ? (
          <label className="field">
            <span className="label">Check out</span>
            <select className="input" value={existing} onChange={(event) => setExisting(event.target.value)}>
              {available.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="git-form-row">
            <label className="field">
              <span className="label">New branch name</span>
              <input className="input" autoFocus value={newBranch} placeholder="feature/thing" onChange={(event) => setNewBranch(event.target.value)} />
            </label>
            <label className="field">
              <span className="label">Based on</span>
              <select className="input" value={base} onChange={(event) => setBase(event.target.value)}>
                <option value="HEAD">HEAD (where you are)</option>
                {localBranches.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        <div className="field">
          <span className="label">Location</span>
          <div className="git-folder">
            <input className="input" value={dir} placeholder="Choose a parent folder" aria-label="Parent folder" onChange={(event) => setDir(event.target.value)} />
            <button className="btn" onClick={async () => setDir((await pickFolder('Put the worktree in')) ?? dir)}>
              <Icon name="folder" size={14} />
              Choose…
            </button>
          </div>
        </div>

        <label className="field">
          <span className="label">Folder name</span>
          <input
            className="input"
            value={name}
            placeholder="repo-branch"
            onChange={(event) => {
              setName(event.target.value)
              setNameEdited(true)
            }}
            onKeyDown={(event) => event.key === 'Enter' && void create()}
          />
        </label>
      </div>
    </Dialog>
  )
}

/** The repository's worktrees: several branches checked out at once, each in a folder of its own. */
export function Worktrees() {
  const { repoPath, worktrees } = useGit(useShallow((s) => ({ repoPath: s.repo?.path, worktrees: s.worktrees })))
  const { loadWorktrees, removeWorktree, pruneWorktrees, lockWorktree, openPath, openDialogFor, reveal, copy } = useGit.getState()

  useEffect(() => void loadWorktrees(), [loadWorktrees, repoPath])

  const rowMenu = (tree: Worktree): MenuEntry[] => [
    ...(tree.isCurrent ? [] : ([{ label: 'Open in a tab', icon: 'folderOpen', run: () => openPath(tree.path) }] as MenuEntry[])),
    { label: 'Show in file manager', icon: 'external', run: () => reveal(tree.path) },
    { label: 'Copy path', icon: 'copy', run: () => copy(tree.path, 'path') },
    ...actionsFor(`repo:${tree.path}`),
    ...(tree.isMain
      ? []
      : ([
          'divider',
          { label: tree.locked ? 'Unlock' : 'Lock', icon: 'lock', run: () => lockWorktree(tree.path, !tree.locked) },
          ...(tree.isCurrent ? [] : [{ label: 'Remove worktree', icon: 'trash', danger: true, run: () => removeWorktree(tree.path) }])
        ] as MenuEntry[]))
  ]

  return (
    <div className="git-screen">
      <div className="git-screen-head">
        <div>
          <h2>Worktrees</h2>
          <p>Check out several branches at once, each in its own folder, with no stashing to switch between them.</p>
        </div>
        <div className="git-screen-tools">
          <button className="btn" onClick={pruneWorktrees} title="Forget worktrees whose folders have been deleted">
            <Icon name="refresh" size={14} />
            Prune
          </button>
          <button className="btn btn-primary" onClick={() => openDialogFor({ kind: 'worktree' })}>
            <Icon name="plus" size={14} />
            New worktree
          </button>
        </div>
      </div>

      <div className="git-wt-list scroll">
        {worktrees.map((tree) => (
          <div key={tree.path} className={`git-wt ${tree.isCurrent ? 'current' : ''}`} onContextMenu={(event) => menuAt(event, rowMenu(tree))}>
            <Icon name="worktree" size={16} />
            <div className="git-wt-main">
              <div className="git-wt-top">
                <span className="git-wt-name">{baseName(tree.path)}</span>
                {tree.branch ? (
                  <span className="chip git-wt-badge">
                    <Icon name="branch" size={11} /> {tree.branch}
                  </span>
                ) : tree.detached ? (
                  <span className="chip chip-warn git-wt-badge">detached{tree.head ? ` at ${tree.head}` : ''}</span>
                ) : tree.bare ? (
                  <span className="chip git-wt-badge">bare</span>
                ) : null}
                {tree.isMain && <span className="chip chip-faint git-wt-badge">main worktree</span>}
                {tree.isCurrent && <span className="chip chip-faint git-wt-badge">this tab</span>}
                {tree.locked && (
                  <span className="chip chip-warn git-wt-badge" title={tree.lockedReason ?? 'Locked: it can be neither removed nor pruned'}>
                    <Icon name="lock" size={11} /> locked
                  </span>
                )}
                {tree.prunable && (
                  <span className="chip chip-danger git-wt-badge" title="Its folder is gone. Prune to forget it">
                    missing
                  </span>
                )}
              </div>
              <div className="git-wt-path mono">{tree.path}</div>
            </div>
            {!tree.isCurrent && !tree.prunable && (
              <button className="btn btn-sm" onClick={() => openPath(tree.path)}>
                Open
              </button>
            )}
            {!tree.isMain && (
              <button className="btn btn-sm btn-danger" disabled={tree.isCurrent} title={tree.isCurrent ? "You can't remove the worktree you are in" : 'Remove this worktree'} onClick={() => removeWorktree(tree.path)}>
                Remove
              </button>
            )}
            <button className="icon-btn" title="More" onClick={(event) => menuAt(event, rowMenu(tree))}>
              <Icon name="more" size={15} />
            </button>
          </div>
        ))}
        {worktrees.length === 0 && <div className="git-hint">No worktrees yet.</div>}
      </div>
    </div>
  )
}
