import { useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { actionsFor } from '../../../shell/links'
import { confirm, menuAt, type MenuEntry } from '../../../shell/store'
import { joinPath } from '../git/exec'
import { buildFileTree, flattenTree, treeFilePaths, type FlatRow, type TreeFolderNode } from '../lib/file-tree'
import { changeCount, useGit } from '../store'
import type { FileStatus } from '../types'
import { FileMark } from './FileMark'

const FILES_VIEW_KEY = 'voxbase.git.filesView'

type Section = 'u' | 's'

function FileRow({
  file,
  staged,
  label,
  depth,
  active,
  selected,
  onClick,
  onContextMenu,
  onToggle,
  onDiscard
}: {
  file: FileStatus
  staged: boolean
  label: string
  depth: number
  active: boolean
  selected: boolean
  onClick: (event: MouseEvent) => void
  onContextMenu: (event: MouseEvent) => void
  onToggle: () => void
  onDiscard?: () => void
}) {
  return (
    <div
      className={`git-file ${active ? 'active' : ''} ${selected ? 'selected' : ''}`}
      style={{ paddingLeft: 6 + depth * 14 }}
      onClick={onClick}
      onContextMenu={onContextMenu}
      title={file.path}
    >
      <FileMark type={file.type} />
      <span className="git-file-path">{label}</span>
      {onDiscard && (
        <button className="git-file-action" onClick={(event) => (event.stopPropagation(), onDiscard())} title="Discard changes">
          <Icon name="undo" size={13} />
        </button>
      )}
      <button className="git-file-action" onClick={(event) => (event.stopPropagation(), onToggle())} title={staged ? 'Unstage' : 'Stage'}>
        <Icon name={staged ? 'minus' : 'plus'} size={14} />
      </button>
    </div>
  )
}

export function StagingPanel() {
  const git = useGit(
    useShallow((s) => ({
      status: s.status,
      stage: s.stage,
      unstage: s.unstage,
      discard: s.discard,
      commit: s.commit,
      stageMany: s.stageMany,
      unstageMany: s.unstageMany,
      discardMany: s.discardMany,
      stashChanges: s.stashChanges,
      selectWorkingFile: s.selectWorkingFile,
      selectedFile: s.selectedFile,
      copy: s.copy,
      busy: s.busy
    }))
  )
  const [message, setMessage] = useState('')
  const [amend, setAmend] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<number | null>(null)
  const [mode, setMode] = useState<'list' | 'tree'>(() => (localStorage.getItem(FILES_VIEW_KEY) === 'tree' ? 'tree' : 'list'))
  // Collapsed folders, keyed "<section>:<path>" so the two lists collapse independently.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const setViewMode = (next: 'list' | 'tree') => {
    setMode(next)
    localStorage.setItem(FILES_VIEW_KEY, next)
  }

  const q = query.trim().toLowerCase()
  const status = git.status
  const staged = useMemo(() => (status?.staged ?? []).filter((file) => !q || file.path.toLowerCase().includes(q)), [status, q])
  const unstaged = useMemo(
    () => [...(status?.conflicted ?? []), ...(status?.unstaged ?? [])].filter((file) => !q || file.path.toLowerCase().includes(q)),
    [status, q]
  )

  const uTree = useMemo(() => buildFileTree(unstaged), [unstaged])
  const sTree = useMemo(() => buildFileTree(staged), [staged])
  const collapsedFor = (section: Section) => new Set([...collapsed].filter((key) => key[0] === section).map((key) => key.slice(2)))

  // The rows each section renders: a flat file list, or the flattened folder tree.
  const asFileRow = (file: FileStatus): FlatRow<FileStatus> => ({ node: { type: 'file', name: file.path, path: file.path, item: file }, depth: 0 })
  const uRows = mode === 'tree' ? flattenTree(uTree, collapsedFor('u')) : unstaged.map(asFileRow)
  const sRows = mode === 'tree' ? flattenTree(sTree, collapsedFor('s')) : staged.map(asFileRow)

  // Ordered axis of visible files (unstaged then staged) for shift-range + indexing.
  const entries: { path: string; staged: boolean; node: object; file: FileStatus }[] = []
  for (const row of uRows) if (row.node.type === 'file') entries.push({ path: row.node.path, staged: false, node: row.node, file: row.node.item })
  for (const row of sRows) if (row.node.type === 'file') entries.push({ path: row.node.path, staged: true, node: row.node, file: row.node.item })
  const orderedPaths = entries.map((entry) => entry.path)
  const nodeIndex = new Map<object, number>()
  entries.forEach((entry, index) => nodeIndex.set(entry.node, index))
  const selectedPaths = [...new Set(orderedPaths.filter((path) => selected.has(path)))]
  const selCount = selectedPaths.length

  if (!status) return <div className="git-hint">Reading the working tree…</div>

  const merging = status.conflicted.length > 0
  const canCommit = (status.staged.length > 0 || amend) && message.trim().length > 0 && !merging
  const dirty = changeCount(status) > 0

  const clearSelection = () => {
    setSelected(new Set())
    setAnchor(null)
  }
  const toggleFolder = (section: Section, path: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous)
      const key = `${section}:${path}`
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const onRowClick = (index: number, event: MouseEvent) => {
    const path = orderedPaths[index]
    if (event.shiftKey && anchor !== null) {
      event.preventDefault()
      setSelected(new Set(orderedPaths.slice(Math.min(anchor, index), Math.max(anchor, index) + 1)))
    } else if (event.ctrlKey || event.metaKey) {
      setSelected((previous) => {
        const next = new Set(previous)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
      })
      setAnchor(index)
    } else {
      setSelected(new Set([path]))
      setAnchor(index)
      void git.selectWorkingFile(path, entries[index].staged)
    }
  }

  const discard = async (paths: string[]) => {
    const one = paths.length === 1
    const ok = await confirm({
      title: one ? `Discard changes to ${paths[0]}?` : `Discard changes to ${paths.length} files?`,
      message: 'Files go back to how they were at the last commit, and new files are deleted. This cannot be undone.',
      confirm: 'Discard changes',
      danger: true
    })
    if (!ok) return
    await (one ? git.discard(paths[0]) : git.discardMany(paths))
    clearSelection()
  }

  const stashPaths = async (paths: string[]) => {
    if (!(await git.stashChanges(paths))) return
    clearSelection()
  }

  const onRowContextMenu = (index: number, event: MouseEvent) => {
    const entry = entries[index]
    let targets = selectedPaths
    if (!selected.has(entry.path)) {
      setSelected(new Set([entry.path]))
      setAnchor(index)
      targets = [entry.path]
    }
    const count = targets.length
    const items: MenuEntry[] =
      count > 1
        ? [
            { label: `Stage ${count} files`, icon: 'plus', run: () => git.stageMany(targets) },
            { label: `Unstage ${count} files`, icon: 'minus', run: () => git.unstageMany(targets) },
            { label: `Stash ${count} files`, icon: 'layers', run: () => stashPaths(targets) },
            { label: 'Copy paths', icon: 'copy', run: () => git.copy(targets.join('\n'), 'paths') },
            'divider',
            { label: `Discard ${count} files`, icon: 'undo', danger: true, run: () => discard(targets) }
          ]
        : [
            entry.staged
              ? { label: 'Unstage', icon: 'minus', run: () => git.unstage(entry.path) }
              : { label: 'Stage', icon: 'plus', run: () => git.stage(entry.path) },
            { label: 'Stash this file', icon: 'layers', run: () => stashPaths([entry.path]) },
            { label: 'View file history', icon: 'clock', run: () => useGit.getState().openFileHistory(entry.path) },
            { label: 'Copy path', icon: 'copy', run: () => git.copy(entry.path, 'path') },
            ...actionsFor(`file:${joinPath(useGit.getState().repo?.path ?? '', entry.path)}`),
            ...(entry.staged ? [] : (['divider', { label: 'Discard changes', icon: 'undo', danger: true, run: () => discard([entry.path]) }] as MenuEntry[]))
          ]
    menuAt(event, items)
  }

  // Right-clicking a folder acts on every file beneath it.
  const onFolderContextMenu = (node: TreeFolderNode<FileStatus>, sectionStaged: boolean, event: MouseEvent) => {
    const paths = treeFilePaths([node])
    const copy: MenuEntry = { label: 'Copy folder path', icon: 'copy', run: () => git.copy(node.path, 'path') }
    menuAt(
      event,
      sectionStaged
        ? [{ label: `Unstage folder (${paths.length})`, icon: 'minus', run: () => git.unstageMany(paths) }, copy]
        : [
            { label: `Stage folder (${paths.length})`, icon: 'plus', run: () => git.stageMany(paths) },
            { label: `Stash folder (${paths.length})`, icon: 'layers', run: () => stashPaths(paths) },
            copy,
            'divider',
            { label: `Discard folder (${paths.length})`, icon: 'undo', danger: true, run: () => discard(paths) }
          ]
    )
  }

  const onCommit = async () => {
    if (!canCommit) return
    if (!(await git.commit(message.trim(), amend))) return
    setMessage('')
    setAmend(false)
  }

  const isActive = (path: string, sectionStaged: boolean) =>
    git.selectedFile?.file === path && git.selectedFile.staged === sectionStaged && !git.selectedFile.commitHash

  const renderRows = (rows: FlatRow<FileStatus>[], sectionStaged: boolean): ReactNode[] => {
    const section: Section = sectionStaged ? 's' : 'u'
    return rows.map((row) => {
      const node = row.node
      if (node.type === 'folder') {
        const closed = collapsed.has(`${section}:${node.path}`)
        return (
          <div
            key={`folder-${section}-${node.path}`}
            className="git-file folder"
            style={{ paddingLeft: 6 + row.depth * 14 }}
            onClick={() => toggleFolder(section, node.path)}
            onContextMenu={(event) => onFolderContextMenu(node, sectionStaged, event)}
            title={node.path}
          >
            <Icon name={closed ? 'chevron' : 'chevronDown'} size={12} />
            <Icon name="folder" size={13} />
            <span className="git-file-path">{node.name}</span>
          </div>
        )
      }
      const file = node.item
      const index = nodeIndex.get(node) ?? 0
      return (
        <FileRow
          key={`${section}-${file.path}`}
          file={file}
          staged={sectionStaged}
          label={mode === 'tree' ? node.name : file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
          depth={mode === 'tree' ? row.depth : 0}
          active={isActive(file.path, sectionStaged)}
          selected={selected.has(file.path)}
          onClick={(event) => onRowClick(index, event)}
          onContextMenu={(event) => onRowContextMenu(index, event)}
          onToggle={() => (sectionStaged ? git.unstage(file.path) : git.stage(file.path))}
          onDiscard={sectionStaged ? undefined : () => discard([file.path])}
        />
      )
    })
  }

  return (
    <div className="git-staging">
      <div className="git-staging-tools">
        <div className="search">
          <Icon name="search" size={14} />
          <input value={query} placeholder="Filter files" aria-label="Filter files" onChange={(event) => setQuery(event.target.value)} />
          {query && (
            <button className="git-clear" onClick={() => setQuery('')} title="Clear the filter">
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
        <div className="segmented">
          <button className={mode === 'list' ? 'on' : ''} onClick={() => setViewMode('list')} title="Show a flat list">
            <Icon name="list" size={14} />
          </button>
          <button className={mode === 'tree' ? 'on' : ''} onClick={() => setViewMode('tree')} title="Show folders">
            <Icon name="folder" size={14} />
          </button>
        </div>
      </div>

      {/* A single click is just "view this file"; the strip is for a selection of several. */}
      {selCount > 1 && (
        <div className="git-selection">
          <span>{selCount} selected</span>
          <div className="bar-spacer" />
          <button className="btn btn-sm btn-ghost" onClick={() => stashPaths(selectedPaths)}>
            Stash these
          </button>
          <button className="btn btn-sm btn-ghost" onClick={clearSelection}>
            Clear selection
          </button>
        </div>
      )}

      <div className="git-stage-section">
        <div className="git-section-head">
          <span>Unstaged</span>
          <span className="git-count">{unstaged.length}</span>
          <div className="bar-spacer" />
          {unstaged.length > 0 && (
            <button className="btn btn-sm btn-ghost" onClick={() => git.stageMany(unstaged.map((file) => file.path))}>
              Stage all
            </button>
          )}
        </div>
        <div className="git-files scroll">
          {renderRows(uRows, false)}
          {unstaged.length === 0 && <div className="git-hint">{q ? 'No unstaged file matches.' : 'Nothing to stage.'}</div>}
        </div>
      </div>

      <div className="git-stage-section">
        <div className="git-section-head">
          <span>Staged</span>
          <span className="git-count">{staged.length}</span>
          <div className="bar-spacer" />
          {staged.length > 0 && (
            <button className="btn btn-sm btn-ghost" onClick={() => git.unstageMany(staged.map((file) => file.path))}>
              Unstage all
            </button>
          )}
        </div>
        <div className="git-files scroll">
          {renderRows(sRows, true)}
          {staged.length === 0 && <div className="git-hint">{q ? 'No staged file matches.' : 'Nothing staged yet.'}</div>}
        </div>
      </div>

      <div className="git-commit-box">
        <textarea
          className="input"
          placeholder="Commit message"
          aria-label="Commit message"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') void onCommit()
          }}
        />
        <div className="git-commit-actions">
          <label className="git-amend" title="Replace the last commit with these changes and this message">
            <input type="checkbox" checked={amend} onChange={(event) => setAmend(event.target.checked)} />
            Amend last commit
          </label>
          <div className="bar-spacer" />
          <button
            className="btn btn-sm"
            disabled={!dirty || !!git.busy}
            onClick={() => stashPaths(selCount > 1 ? selectedPaths : [])}
            title={selCount > 1 ? `Stash the ${selCount} selected files` : 'Put all your changes aside for later'}
          >
            <Icon name="layers" size={13} />
            Stash{selCount > 1 ? ` ${selCount} files` : ''}
          </button>
          <button
            className="btn btn-sm btn-primary"
            disabled={!canCommit}
            onClick={onCommit}
            title={merging ? 'Resolve the conflicts first' : 'Commit the staged files (Ctrl Enter)'}
          >
            <Icon name="check" size={14} />
            {amend ? 'Amend' : 'Commit'}
            {staged.length > 0 ? ` ${staged.length} file${staged.length === 1 ? '' : 's'}` : ''}
          </button>
        </div>
      </div>
    </div>
  )
}
