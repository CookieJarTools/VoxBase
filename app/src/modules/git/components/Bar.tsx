import { useCallback, useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { actionsFor } from '../../../shell/links'
import { menuAt, type MenuEntry } from '../../../shell/store'
import { useGit } from '../store'

/** The module's top strip: the open repositories, where HEAD is, and the remote actions. */
export function Bar() {
  const git = useGit(
    useShallow((s) => ({
      repo: s.repo,
      openRepos: s.openRepos,
      recent: s.recent,
      busy: s.busy,
      drawerOpen: s.drawerOpen,
      favourites: s.favourites,
      workspaces: s.workspaces,
      activeWorkspaceId: s.activeWorkspaceId,
      minimal: s.noobMode
    }))
  )
  const { openDialog, openPath, switchRepo, closeRepo, refresh, fetch, pull, push, toggleDrawer, toggleFav, copy, reveal, openDialogFor } = useGit.getState()
  const { createWorkspace, switchWorkspace, renameWorkspace, deleteWorkspace } = useGit.getState()
  const workspace = git.workspaces.find((item) => item.id === git.activeWorkspaceId)

  const workspaceMenu = (): MenuEntry[] => [
    ...git.workspaces.map((item): MenuEntry => ({ label: `${item.name} (${item.repos.length})`, icon: item.id === git.activeWorkspaceId ? 'check' : 'layers', run: () => switchWorkspace(item.id) })),
    'divider',
    { label: 'New workspace…', icon: 'plus', run: createWorkspace },
    { label: 'Rename this workspace…', icon: 'edit', run: () => renameWorkspace(git.activeWorkspaceId) },
    ...(git.workspaces.length > 1 ? ([{ label: 'Delete this workspace', icon: 'trash', danger: true, run: () => deleteWorkspace(git.activeWorkspaceId) }] as MenuEntry[]) : [])
  ]
  const head = git.repo?.head
  const busy = !!git.busy
  const faved = (path: string) => git.favourites.repos.includes(path)

  const openMenu = (): MenuEntry[] => {
    const open = new Set(git.openRepos.map((repo) => repo.path))
    // Favourite repositories first, then the rest in the order they were last opened.
    const others = git.recent.filter((repo) => !open.has(repo.path)).sort((a, b) => Number(faved(b.path)) - Number(faved(a.path)))
    return [
      { label: 'Open repository…', icon: 'folderOpen', run: openDialog },
      { label: 'Clone repository…', icon: 'download', run: () => openDialogFor({ kind: 'clone' }) },
      { label: 'New repository…', icon: 'plus', run: () => openDialogFor({ kind: 'newRepo' }) },
      ...(others.length > 0 ? (['divider'] as MenuEntry[]) : []),
      ...others.map((repo): MenuEntry => ({ label: repo.name, icon: faved(repo.path) ? 'star' : 'folder', run: () => openPath(repo.path) }))
    ]
  }

  const closeOthers = async (path: string) => {
    for (const other of git.openRepos) if (other.path !== path) await closeRepo(other.path)
  }

  const tabMenu = (path: string): MenuEntry[] => [
    { label: faved(path) ? 'Remove from favourites' : 'Add to favourites', icon: 'star', run: () => toggleFav('repo', path) },
    { label: 'Copy path', icon: 'copy', run: () => copy(path, 'path') },
    { label: 'Show in file manager', icon: 'external', run: () => reveal(path) },
    ...actionsFor(`repo:${path}`),
    'divider',
    { label: 'Close repository', icon: 'close', run: () => closeRepo(path) },
    ...(git.openRepos.length > 1 ? ([{ label: 'Close the others', icon: 'close', run: () => closeOthers(path) }] as MenuEntry[]) : [])
  ]

  // The open repository's tab is brought into view when it changes, whichever way it was chosen. Not on
  // every render, or it would pull the strip back while the user scrolls it.
  const tabs = useRef<HTMLDivElement>(null)
  const shownPath = git.repo?.path
  useEffect(() => {
    tabs.current?.querySelector('.git-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [shownPath, git.openRepos.length])

  // Which ends of the strip have tabs hidden past them, for the fades that stand in for a scrollbar.
  const [more, setMore] = useState({ left: false, right: false })
  const measure = useCallback(() => {
    const strip = tabs.current
    if (!strip) return
    const left = strip.scrollLeft > 1
    const right = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1
    setMore((was) => (was.left === left && was.right === right ? was : { left, right }))
  }, [])
  useEffect(() => {
    const strip = tabs.current
    if (!strip) return
    measure()
    const watcher = new ResizeObserver(measure)
    watcher.observe(strip)
    return () => watcher.disconnect()
  }, [measure, git.openRepos.length])

  return (
    <header className="bar git-bar">
      <button className="btn btn-sm btn-ghost git-workspace" onClick={(event) => menuAt(event, workspaceMenu())} title="Workspaces: named groups of repository tabs">
        <Icon name="layers" size={14} />
        <span>{workspace?.name ?? 'Workspace'}</span>
        <Icon name="chevronDown" size={12} />
      </button>
      <div
        ref={tabs}
        className={`git-tabs ${more.left ? 'more-left' : ''} ${more.right ? 'more-right' : ''}`}
        role="tablist"
        onScroll={measure}
        // A mouse wheel turns up and down; here that moves along the tabs.
        onWheel={(event) => {
          if (event.deltaY !== 0 && event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY
        }}
      >
        {git.openRepos.map((repo) => {
          const active = repo.path === git.repo?.path
          return (
            <div
              key={repo.path}
              className={`git-tab ${active ? 'active' : ''}`}
              role="tab"
              aria-selected={active}
              title={repo.path}
              onClick={() => switchRepo(repo.path)}
              onContextMenu={(event) => menuAt(event, tabMenu(repo.path))}
              onAuxClick={(event) => event.button === 1 && closeRepo(repo.path)}
            >
              {faved(repo.path) && <Icon name="star" size={11} filled className="git-star" />}
              <span className="git-tab-name">{repo.name}</span>
              <button className="git-tab-close" title="Close repository" onClick={(event) => (event.stopPropagation(), closeRepo(repo.path))}>
                <Icon name="close" size={12} />
              </button>
            </div>
          )
        })}
      </div>
      <button className="icon-btn" title="Open a repository" onClick={(event) => menuAt(event, openMenu())}>
        <Icon name="plus" size={15} />
      </button>

      <div className="bar-spacer" />

      {git.busy && (
        <span className="git-busy">
          <Icon name="spinner" size={13} className="spin" />
          {git.busy}
        </span>
      )}

      {head && !git.minimal && (
        <>
          <div className="git-head" title={head.detached ? 'HEAD is detached' : head.upstream ? `Tracks ${head.upstream}` : 'This branch has no upstream yet'}>
            <Icon name={head.detached ? 'commit' : 'branch'} size={14} />
            <span className="git-head-name">{head.detached ? (head.hash ?? 'no commits') : head.branch}</span>
            {head.ahead > 0 && (
              <span className="git-ahead" title={`${head.ahead} to push`}>
                <Icon name="arrowUp" size={11} />
                {head.ahead}
              </span>
            )}
            {head.behind > 0 && (
              <span className="git-behind" title={`${head.behind} to pull`}>
                <Icon name="arrowDown" size={11} />
                {head.behind}
              </span>
            )}
          </div>

          <button className="btn btn-sm btn-ghost" onClick={fetch} disabled={busy} title="Fetch every remote and prune deleted branches (Ctrl Shift F)">
            <Icon name="download" size={14} />
            Fetch
          </button>
          <button className="btn btn-sm btn-ghost" onClick={pull} disabled={busy || !head.upstream} title={head.upstream ? 'Pull, fast-forward only (Ctrl Shift L)' : 'This branch has no upstream to pull from'}>
            <Icon name="arrowDown" size={14} />
            Pull
          </button>
          <button
            className={`btn btn-sm ${head.ahead > 0 ? 'btn-primary' : 'btn-ghost'}`}
            onClick={push}
            disabled={busy || head.detached || !head.hash}
            title={head.detached ? "A detached HEAD can't be pushed" : head.upstream ? 'Push (Ctrl Shift U)' : 'Push this branch to origin and track it (Ctrl Shift U)'}
          >
            <Icon name="arrowUp" size={14} />
            Push
          </button>
          <button className="icon-btn" onClick={refresh} title="Refresh (F5)">
            <Icon name="refresh" size={15} />
          </button>
        </>
      )}
      <button className={`icon-btn ${git.drawerOpen ? 'on' : ''}`} onClick={() => toggleDrawer()} title="Show the git log (Ctrl `)">
        <Icon name="terminal" size={15} />
      </button>
    </header>
  )
}
