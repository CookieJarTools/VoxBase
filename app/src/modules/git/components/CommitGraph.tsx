import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { actionsFor } from '../../../shell/links'
import { confirm, menuAt, type MenuEntry } from '../../../shell/store'
import { laneColor, relativeTime, shortHash } from '../lib/format'
import { maxLaneCount, reachableFrom } from '../lib/graph/layout'
import { dedupeRefs, isBaseBranch } from '../lib/refs'
import { matchCommit } from '../lib/search'
import { branchRef, commitRef } from '../links'
import { useGit } from '../store'
import type { Commit, GraphRow, Ref } from '../types'

const LW = 15 // lane width in px
const NODE_R = 4.5
const PAD = 12
/** `--row-dense` */
const ROW_H = 36

function edgePath(x1: number, y1: number, x2: number, y2: number): string {
  if (x1 === x2) return `M${x1} ${y1} L${x2} ${y2}`
  const my = (y1 + y2) / 2
  return `M${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`
}

/** Lines and nodes off the checked-out branch fade back so its history reads first. */
const OFF_OPACITY = 0.28

function GraphCell({
  row,
  width,
  onBranch,
  isHead
}: {
  row: GraphRow
  width: number
  /** Commits in the current branch's history; null when unknown (nothing is dimmed). */
  onBranch: Set<string> | null
  isHead: boolean
}) {
  const cx = (lane: number) => lane * LW + LW / 2 + PAD
  const mid = ROW_H / 2
  const lit = (hashes: string[]) => !onBranch || hashes.some((hash) => onBranch.has(hash))
  return (
    <svg className="git-graph-cell" width={width} height={ROW_H} style={{ minWidth: width }}>
      {row.edges.map((edge, index) => (
        <path
          key={index}
          d={edgePath(cx(edge.fromLane), edge.fromTop ? 0 : mid, cx(edge.toLane), edge.toBottom ? ROW_H : mid)}
          fill="none"
          stroke={laneColor(edge.color)}
          strokeWidth={1.6}
          opacity={lit(edge.from) ? 1 : OFF_OPACITY}
        />
      ))}
      {isHead ? (
        // HEAD: a hollow ring, so "you are here" reads at a glance.
        <circle cx={cx(row.lane)} cy={mid} r={NODE_R + 0.5} fill="var(--bg)" stroke={laneColor(row.color)} strokeWidth={2.2} />
      ) : (
        <circle
          cx={cx(row.lane)}
          cy={mid}
          r={NODE_R}
          fill={laneColor(row.color)}
          stroke="var(--bg)"
          strokeWidth={1.6}
          opacity={lit([row.commit.hash]) ? 1 : OFF_OPACITY}
        />
      )}
    </svg>
  )
}

/**
 * What a decoration on a commit actually is. Falls back to the remote-prefix check
 * because a decoration can name a remote branch that isn't in the local ref list.
 */
function refKind(name: string, refs: Ref[], remotes: Set<string>): 'localBranch' | 'remoteBranch' | 'tag' {
  const known = refs.find((ref) => ref.name === name)
  if (known?.type === 'tag' || known?.type === 'localBranch' || known?.type === 'remoteBranch') return known.type
  return remotes.has(name.split('/')[0]) ? 'remoteBranch' : 'localBranch'
}

/** Checking out anything but a branch detaches HEAD: say so before doing it. */
async function checkoutDetached(what: string, ref: string) {
  const ok = await confirm({
    title: `Check out ${what}?`,
    message: "This detaches HEAD: you'll see the code as it was, but you won't be on a branch, so you can't push from there. To work on it, create a branch there instead.",
    confirm: 'Check out anyway'
  })
  if (ok) await useGit.getState().checkout(ref)
}

/** Right-clicking a badge acts on that ref, not on the commit under it. */
function refMenu(name: string, kind: ReturnType<typeof refKind>): MenuEntry[] {
  const git = useGit.getState()
  const current = git.repo?.head.branch
  const copyName: MenuEntry = { label: 'Copy name', icon: 'copy', run: () => git.copy(name, 'name') }
  if (kind === 'tag') {
    return [
      { label: `Check out tag ${name}`, icon: 'tag', run: () => checkoutDetached(`tag ${name}`, name) },
      copyName,
      'divider',
      { label: 'Delete tag', icon: 'trash', danger: true, run: () => git.deleteTag(name) }
    ]
  }
  const items: MenuEntry[] = []
  if (name !== current) {
    items.push({ label: `Check out ${name}`, icon: 'branch', run: () => git.checkout(name) })
    if (current) items.push({ label: `Merge into ${current}`, icon: 'merge', run: () => git.merge(name) })
  }
  if (kind === 'localBranch') {
    items.push({ label: 'Pull from its remote', icon: 'arrowDown', run: () => git.pullBranch(name) })
    if (!isBaseBranch(name)) items.push({ label: 'Create pull request', icon: 'external', run: () => git.createPrFor(name) })
    items.push({ label: 'Rename', icon: 'edit', run: () => git.renameBranch(name) })
  }
  items.push(copyName)
  if (kind === 'localBranch' && git.repo) items.push(...actionsFor(branchRef(git.repo.path, name)))
  if (kind === 'localBranch' && name !== current) {
    items.push('divider', { label: 'Delete branch', icon: 'trash', danger: true, run: () => git.deleteBranch(name) })
  }
  return items
}

function commitMenu(commit: Commit, branches: string[]): MenuEntry[] {
  const git = useGit.getState()
  const faved = git.isFav('commit', commit.hash)
  return [
    // If this commit is the tip of a branch, offer to switch straight to it:
    // that's almost always what you want, and it avoids detaching HEAD.
    ...branches.map((name): MenuEntry => ({ label: `Check out ${name}`, icon: 'branch', run: () => git.checkout(name) })),
    { label: 'Check out this commit', icon: 'commit', run: () => checkoutDetached('this commit', commit.hash) },
    'divider',
    { label: 'Create branch here', icon: 'branch', run: () => git.newBranch(commit.hash) },
    { label: 'Create tag here', icon: 'tag', run: () => git.newTag(commit.hash) },
    { label: 'Reword message', icon: 'edit', run: () => git.rewordCommit(commit.hash) },
    { label: 'Revert this commit', icon: 'undo', run: () => git.revert(commit.hash) },
    'divider',
    { label: faved ? 'Remove from favourites' : 'Add to favourites', icon: 'star', run: () => git.toggleFav('commit', commit.hash) },
    { label: 'Copy hash', icon: 'copy', run: () => git.copy(commit.hash, 'hash') },
    { label: 'Copy message', icon: 'copy', run: () => git.copy(commit.subject, 'message') },
    ...(git.repo ? actionsFor(commitRef(git.repo.path, commit.hash)) : [])
  ]
}

function RefBadges({ row, refs, remotes, current }: { row: GraphRow; refs: Ref[]; remotes: Set<string>; current: string | null }) {
  const visible = useMemo(() => dedupeRefs(row.commit.refs, remotes), [row.commit.refs, remotes])
  if (visible.length === 0) return null
  return (
    <span className="git-badges">
      {visible.slice(0, 5).map((name) => {
        const kind = refKind(name, refs, remotes)
        return (
          <span
            key={name}
            className={`git-badge ${name === current ? 'head' : ''} ${kind === 'remoteBranch' ? 'remote' : ''}`}
            style={{ ['--lane' as string]: laneColor(row.color) } as CSSProperties}
            title={name === current ? `${name} (the branch you are on)` : name}
            onContextMenu={(event) => menuAt(event, refMenu(name, kind))}
          >
            {kind === 'tag' && <Icon name="tag" size={10} />}
            {name === current && <Icon name="check" size={10} />}
            {name}
          </span>
        )
      })}
    </span>
  )
}

export function CommitGraph() {
  const { rows, refs, selectedHash, pendingScroll, searchFocus, current, headHash, favourites, repoPath } = useGit(
    useShallow((s) => ({
      rows: s.rows,
      refs: s.refs,
      selectedHash: s.selectedHash,
      pendingScroll: s.pendingScroll,
      searchFocus: s.searchFocus,
      current: s.repo?.head.branch ?? null,
      headHash: s.repo?.head.hash,
      favourites: s.favourites,
      repoPath: s.repo?.path
    }))
  )
  const scrollRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')

  const remotes = useMemo(() => new Set(refs.flatMap((ref) => (ref.type === 'remoteBranch' && ref.remote ? [ref.remote] : []))), [refs])
  const faved = useMemo(() => new Set(repoPath ? favourites.commits[repoPath] : []), [favourites, repoPath])

  const searching = query.trim().length > 0
  const visible = useMemo(() => (searching ? rows.filter((row) => matchCommit(row.commit, query)) : rows), [rows, query, searching])

  // History of the checked-out branch. Everything else is dimmed so it's obvious
  // which line you're on; if HEAD isn't loaded, dim nothing rather than everything.
  const onBranch = useMemo(() => {
    const reachable = reachableFrom(rows, headHash)
    return reachable.size > 0 ? reachable : null
  }, [rows, headHash])

  // While searching the rows are no longer neighbours, so the lanes between them would lie.
  const gutter = useMemo(() => (searching ? PAD : maxLaneCount(rows) * LW + PAD * 2), [rows, searching])

  const virtual = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 20
  })

  useEffect(() => {
    if (searchFocus === 0) return
    searchRef.current?.focus()
    searchRef.current?.select()
  }, [searchFocus])

  // Scroll to a commit requested from elsewhere (e.g. clicking a branch/tag).
  const scrollToIndex = virtual.scrollToIndex
  useEffect(() => {
    if (!pendingScroll) return
    if (searching) return setQuery('')
    const index = visible.findIndex((row) => row.commit.hash === pendingScroll)
    if (index >= 0) scrollToIndex(index, { align: 'center' })
    useGit.getState().consumeScroll()
  }, [pendingScroll, visible, searching, scrollToIndex])

  /** Branches sitting on this commit that could be switched to (tags excluded: they detach). */
  const branchesOn = (commit: Commit) =>
    dedupeRefs(commit.refs, remotes).filter((name) => name !== current && refKind(name, refs, remotes) !== 'tag')

  const moveSelection = (step: number) => {
    const at = visible.findIndex((row) => row.commit.hash === selectedHash)
    const next = visible[Math.min(visible.length - 1, Math.max(0, at + step))]
    if (!next) return
    void useGit.getState().selectCommit(next.commit.hash)
    scrollToIndex(visible.indexOf(next), { align: 'auto' })
  }

  return (
    <div className={`git-graph ${searching ? 'flat' : ''}`} style={{ ['--gutter' as string]: `${gutter}px` } as CSSProperties}>
      <div className="git-graph-tools">
        <div className="search">
          <Icon name="search" size={14} />
          <input
            ref={searchRef}
            value={query}
            placeholder="Search commits by message, hash or author"
            aria-label="Search commits"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              setQuery('')
              event.currentTarget.blur()
            }}
          />
          {query && (
            <button className="git-clear" onClick={() => setQuery('')} title="Clear the search">
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
        {searching && (
          <span className="git-count">
            {visible.length} match{visible.length === 1 ? '' : 'es'}
          </span>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="git-hint">No commits yet. Make the first one from Changes.</div>
      ) : (
        <>
          <div className="git-graph-head">
            <span className="git-graph-cell" />
            <span className="git-col-desc">Description</span>
            <span className="git-col-author">Author</span>
            <span className="git-col-hash">Commit</span>
            <span className="git-col-date">Date</span>
          </div>
          <div
            className="git-graph-scroll"
            ref={scrollRef}
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
              event.preventDefault()
              moveSelection(event.key === 'ArrowDown' ? 1 : -1)
            }}
          >
            {visible.length === 0 ? (
              <div className="git-hint">No commits match “{query}”.</div>
            ) : (
              <div className="git-graph-inner" style={{ height: virtual.getTotalSize() }}>
                {virtual.getVirtualItems().map((item) => {
                  const row = visible[item.index]
                  const commit = row.commit
                  const isHead = !!headHash && commit.hash.startsWith(headHash)
                  const off = onBranch !== null && !onBranch.has(commit.hash)
                  return (
                    <div
                      key={commit.hash}
                      className={`git-commit ${commit.hash === selectedHash ? 'selected' : ''} ${off ? 'off' : ''}`}
                      style={{ transform: `translateY(${item.start}px)` }}
                      onClick={() => useGit.getState().selectCommit(commit.hash)}
                      onContextMenu={(event) => {
                        void useGit.getState().selectCommit(commit.hash)
                        menuAt(event, commitMenu(commit, branchesOn(commit)))
                      }}
                    >
                      {searching ? <span className="git-graph-cell" /> : <GraphCell row={row} width={gutter} onBranch={onBranch} isHead={isHead} />}
                      <span className="git-col-desc">
                        {faved.has(commit.hash) && <Icon name="star" size={11} filled className="git-star" />}
                        <RefBadges row={row} refs={refs} remotes={remotes} current={current} />
                        <span className="git-subject">{commit.subject}</span>
                      </span>
                      <span className="git-col-author" title={commit.authorEmail}>
                        {commit.authorName}
                      </span>
                      <span className="git-col-hash">{shortHash(commit.hash)}</span>
                      <span className="git-col-date">{relativeTime(commit.timestamp)}</span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
