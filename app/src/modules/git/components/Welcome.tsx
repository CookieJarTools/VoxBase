import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { useGit } from '../store'

/** Shown while no repository is open. */
export function Welcome() {
  const { recent, openDialog, openPath, openDialogFor, gitOk, gitError, gitVersion, busy, store } = useGit(
    useShallow((s) => ({
      recent: s.recent,
      openDialog: s.openDialog,
      openPath: s.openPath,
      openDialogFor: s.openDialogFor,
      store: s.settingsStore,
      gitOk: s.gitOk,
      gitError: s.gitError,
      gitVersion: s.gitVersion,
      busy: s.busy
    }))
  )

  if (gitOk === null) return <div className="view" />
  if (gitOk === false) {
    return (
      <div className="view">
        <div className="empty">
          <Icon className="empty-art" name="alert" size={30} strokeWidth={1.4} />
          <h2>Git wasn't found</h2>
          <p>{gitError}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="view git-welcome">
      <div className="empty">
        <Icon className="empty-art" name="branch" size={30} strokeWidth={1.4} />
        <h2>Open a repository</h2>
        <p>See its history as a graph, stage and commit changes, and work with branches, tags and stashes.</p>
        <div className="empty-actions">
          <button className="btn btn-primary" onClick={openDialog} disabled={!!busy}>
            <Icon name="folderOpen" size={15} />
            Open repository
          </button>
          <button className="btn" onClick={() => openDialogFor({ kind: 'clone' })} disabled={!!busy}>
            <Icon name="download" size={15} />
            Clone
          </button>
          <button className="btn" onClick={() => openDialogFor({ kind: 'newRepo' })} disabled={!!busy}>
            <Icon name="plus" size={15} />
            New repository
          </button>
        </div>
      </div>

      {recent.length > 0 && (
        <div className="git-recent">
          <div className="nav-heading">Recent</div>
          {recent.map((repo) => (
            <button key={repo.path} className="git-recent-row" onClick={() => openPath(repo.path)} disabled={!!busy}>
              <Icon name="folder" size={15} />
              <span className="git-recent-name">{repo.name}</span>
              <span className="git-recent-path">{repo.path}</span>
            </button>
          ))}
        </div>
      )}

      <div className="git-version">
        git {gitVersion}
        {store?.shared && <span title={store.path}> · Repositories, workspaces, favourites and layout are shared with CrumbTree</span>}
      </div>
    </div>
  )
}
