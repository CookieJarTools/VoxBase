import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon, type IconName } from '../../shell/Icon'
import { actionsFor } from '../../shell/links'
import { confirm, menuAt, type MenuEntry } from '../../shell/store'
import { isBaseBranch } from './lib/refs'
import { filterRefs } from './lib/search'
import { branchRef } from './links'
import { changeCount, useGit, type View } from './store'
import type { Ref } from './types'

const TAG_LIMIT = 60

function ViewItem({ view, icon, label, count }: { view: View; icon: IconName; label: string; count?: number }) {
  const active = useGit((s) => s.view === view)
  return (
    <button className={`nav-item ${active ? 'active' : ''}`} onClick={() => useGit.getState().setView(view)} aria-current={active ? 'page' : undefined}>
      <Icon name={icon} size={16} />
      <span className="nav-label">{label}</span>
      <span className="nav-count">{count || ''}</span>
    </button>
  )
}

function refMenu(ref: Ref, faved: boolean): MenuEntry[] {
  const git = useGit.getState()
  const current = git.repo?.head.branch
  const copyName: MenuEntry = { label: 'Copy name', icon: 'copy', run: () => git.copy(ref.name, 'name') }
  const branchFrom: MenuEntry = { label: 'Create branch from here', icon: 'plus', run: () => git.newBranch(ref.name) }
  if (ref.type === 'head') return [{ label: 'Create branch here', icon: 'plus', run: git.branchHere }, { label: 'Copy hash', icon: 'copy', run: () => git.copy(ref.hash, 'hash') }]
  if (ref.type === 'tag') {
    return [
      { label: 'Check out', icon: 'tag', run: () => checkoutTag(ref.name) },
      branchFrom,
      copyName,
      'divider',
      { label: 'Delete tag', icon: 'trash', danger: true, run: () => git.deleteTag(ref.name) }
    ]
  }
  const merge: MenuEntry[] = current && !ref.current ? [{ label: `Merge into ${current}`, icon: 'merge', run: () => git.merge(ref.name) }] : []
  if (ref.type === 'remoteBranch') return [{ label: 'Check out', icon: 'branch', run: () => git.checkout(ref.name) }, ...merge, branchFrom, copyName]
  return [
    ...(ref.current ? [] : ([{ label: 'Check out', icon: 'branch', run: () => git.checkout(ref.name) }] as MenuEntry[])),
    { label: 'Pull from its remote', icon: 'arrowDown', run: () => git.pullBranch(ref.name) },
    ...merge,
    ...(isBaseBranch(ref.name) ? [] : ([{ label: 'Create pull request', icon: 'external', run: () => git.createPrFor(ref.name) }] as MenuEntry[])),
    'divider',
    branchFrom,
    { label: 'Rename', icon: 'edit', run: () => git.renameBranch(ref.name) },
    { label: faved ? 'Remove from favourites' : 'Add to favourites', icon: 'star', run: () => git.toggleFav('branch', ref.name) },
    copyName,
    ...(git.repo ? actionsFor(branchRef(git.repo.path, ref.name)) : []),
    ...(ref.current ? [] : (['divider', { label: 'Delete branch', icon: 'trash', danger: true, run: () => git.deleteBranch(ref.name) }] as MenuEntry[]))
  ]
}

async function checkoutTag(name: string) {
  const ok = await confirm({
    title: `Check out tag ${name}?`,
    message: "A tag isn't a branch, so this detaches HEAD: you can look around, but you can't push from there.",
    confirm: 'Check out anyway'
  })
  if (ok) await useGit.getState().checkout(name)
}

function RefRow({ item, faved = false }: { item: Ref; faved?: boolean }) {
  const { focusCommit, checkout, deleteBranch } = useGit.getState()
  const icon: IconName = item.type === 'tag' ? 'tag' : item.type === 'remoteBranch' ? 'cloud' : item.type === 'head' ? 'commit' : 'branch'
  const canCheckOut = (item.type === 'localBranch' || item.type === 'remoteBranch') && !item.current
  return (
    <button
      className={`nav-item git-ref ${item.current ? 'current' : ''}`}
      onClick={() => focusCommit(item.hash)}
      onDoubleClick={() => canCheckOut && checkout(item.name)}
      onContextMenu={(event) => menuAt(event, refMenu(item, faved))}
      title={item.current ? `${item.name}: the branch you are on` : canCheckOut ? `${item.name}: double-click to check out` : item.name}
    >
      <Icon name={icon} size={14} />
      <span className="nav-label">{item.remote ? item.name.slice(item.remote.length + 1) : item.name}</span>
      {faved && <Icon name="star" size={11} filled className="git-star" />}
      {item.gone && (
        <span
          className="git-gone"
          role="button"
          title={`${item.upstream ?? 'Its remote branch'} was deleted on the remote. Click to delete this local branch too`}
          onClick={(event) => {
            event.stopPropagation()
            void deleteBranch(item.name)
          }}
        >
          <Icon name="alert" size={12} />
        </span>
      )}
      {item.current && <span className="git-current-dot" />}
    </button>
  )
}

/** The module's part of the sidebar: its views, then the open repository's branches, remotes and tags. */
export function Nav() {
  const { refs, hasRepo, changes, stashes, favourites, repoPath, conflicts, merging, minimal, friend } = useGit(
    useShallow((s) => ({
      refs: s.refs,
      hasRepo: !!s.repo,
      changes: changeCount(s.status),
      stashes: s.stashes.length,
      favourites: s.favourites,
      repoPath: s.repo?.path,
      conflicts: s.mergeState?.conflicted.length ?? 0,
      merging: !!s.mergeState?.inProgress,
      minimal: s.noobMode,
      friend: s.gitFriend
    }))
  )
  const [query, setQuery] = useState('')
  const [closed, setClosed] = useState<Set<string>>(new Set())

  const q = query.trim()
  const faved = useMemo(() => new Set(repoPath ? favourites.branches[repoPath] : []), [favourites, repoPath])
  const local = useMemo(() => filterRefs(refs.filter((ref) => ref.type === 'localBranch'), q), [refs, q])
  const favourite = local.filter((ref) => faved.has(ref.name))
  const others = local.filter((ref) => !faved.has(ref.name))
  // The branches you are working on, apart from the shared mainline ones.
  const yourWork = others.filter((ref) => !isBaseBranch(ref.name))
  const baseBranches = others.filter((ref) => isBaseBranch(ref.name))
  const remotes = useMemo(() => {
    const groups = new Map<string, Ref[]>()
    for (const ref of filterRefs(refs.filter((item) => item.type === 'remoteBranch'), q)) {
      if (ref.remote) groups.set(ref.remote, [...(groups.get(ref.remote) ?? []), ref])
    }
    return [...groups]
  }, [refs, q])
  const tags = useMemo(() => filterRefs(refs.filter((ref) => ref.type === 'tag'), q), [refs, q])
  const detached = refs.find((ref) => ref.type === 'head')

  const toggle = (group: string) =>
    setClosed((previous) => {
      const next = new Set(previous)
      if (next.has(group)) next.delete(group)
      else next.add(group)
      return next
    })

  const modes = (
    <div className="git-nav-modes nav-foot">
      <button className="switch-row" role="switch" aria-checked={minimal} onClick={() => useGit.getState().setNoobMode(!minimal)} title="A simpler, guided view in plain words (Ctrl Shift M)">
        <span className="text">Minimal Mode</span>
        <span className={`switch ${minimal ? 'on' : ''}`} />
      </button>
      <button className="switch-row" role="switch" aria-checked={friend} onClick={() => useGit.getState().setGitFriend(!friend)} title="A small companion at the bottom of the module. Purely for company">
        <span className="text">Git friend</span>
        <span className={`switch ${friend ? 'on' : ''}`} />
      </button>
    </div>
  )

  if (!hasRepo) return null
  // Minimal Mode has its own list of work beside its actions.
  if (minimal) return modes
  return (
    <>
      <ViewItem view="history" icon="graph" label="History" />
      <ViewItem view="changes" icon="edit" label="Changes" count={changes} />
      {merging && <ViewItem view="conflicts" icon="alert" label="Conflicts" count={conflicts} />}
      <ViewItem view="stashes" icon="layers" label="Stashes" count={stashes} />
      <ViewItem view="rebase" icon="merge" label="Rebase" />
      <ViewItem view="worktrees" icon="worktree" label="Worktrees" />
      <ViewItem view="lfs" icon="database" label="LFS" />

      <div className="search git-nav-search">
        <Icon name="search" size={14} />
        <input value={query} placeholder="Find a branch or tag" aria-label="Find a branch or tag" onChange={(event) => setQuery(event.target.value)} />
        {query && (
          <button className="git-clear" onClick={() => setQuery('')} title="Clear">
            <Icon name="close" size={12} />
          </button>
        )}
      </div>

      {favourite.length > 0 && (
        <>
          <div className="nav-heading">Favourites</div>
          {favourite.map((ref) => (
            <RefRow key={ref.name} item={ref} faved />
          ))}
        </>
      )}

      {yourWork.length > 0 && (
        <>
          <div className="nav-heading">Your work</div>
          {yourWork.map((ref) => (
            <RefRow key={ref.name} item={ref} />
          ))}
        </>
      )}

      <div className="nav-heading">
        Branches
        <button className="icon-btn" title="Create a branch" onClick={() => useGit.getState().newBranch()}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      {detached && <RefRow item={detached} />}
      {baseBranches.map((ref) => (
        <RefRow key={ref.name} item={ref} />
      ))}
      {local.length === 0 && !detached && <div className="git-nav-empty">{q ? 'No branch matches' : 'No branches yet'}</div>}

      {remotes.map(([remote, list]) => (
        <div key={remote} className="git-nav-group">
          <button className="nav-heading git-nav-toggle" onClick={() => toggle(remote)} aria-expanded={!closed.has(remote)}>
            <Icon name={closed.has(remote) ? 'chevron' : 'chevronDown'} size={12} />
            {remote}
          </button>
          {!closed.has(remote) && list.map((ref) => <RefRow key={ref.name} item={ref} />)}
        </div>
      ))}

      {tags.length > 0 && (
        <div className="git-nav-group">
          <button className="nav-heading git-nav-toggle" onClick={() => toggle('tags')} aria-expanded={!closed.has('tags')}>
            <Icon name={closed.has('tags') ? 'chevron' : 'chevronDown'} size={12} />
            Tags
          </button>
          {!closed.has('tags') && tags.slice(0, TAG_LIMIT).map((ref) => <RefRow key={ref.name} item={ref} />)}
          {!closed.has('tags') && tags.length > TAG_LIMIT && <div className="git-nav-empty">{tags.length - TAG_LIMIT} more: search to find them</div>}
        </div>
      )}
      {modes}
    </>
  )
}
