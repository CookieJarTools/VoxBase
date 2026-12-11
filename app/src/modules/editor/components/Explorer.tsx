import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Icon, type IconName } from '../../../shell/Icon'
import { confirm, fail, menuAt, prompt, toast, type MenuEntry } from '../../../shell/store'
import { saveFile } from '../editor/actions'
import { openFolderSafely } from '../editor/autoSave'
import { closeFolderSafely, closeTabSafely } from '../keymap/actions'
import { ipc, type DirEntry } from '../lib/ipc'
import { languageFor } from '../lib/languages'
import { baseName, isAbsolute, isInside, joinPath, relativePath, samePath } from '../lib/paths'
import { useStore } from '../store/store'
import { pickFolder } from './Welcome'
import { ProjectRow, ProjectSwitcher, openProjectSwitcher } from './ProjectSwitcher'
import { repoRelative } from '../git/git'
import { useGit } from '../git/store'
import { actionsFor, useLinkPicker } from '../../../shell/links'
import { openTerminal } from '../terminal/terminals'

const INDENT = 12
const BASE_PAD = 4

/** Project noise hidden unless "Show hidden files" is on: Unity meta files, generated solution files, logs. */
const HIDDEN = [/\.meta$/i, /\.(csproj|sln)$/i, /\.DotSettings(\.user)?$/i, /^replay_pid.*\.log$/i, /^\.DS_Store$/]

export function isHiddenFile(name: string): boolean {
  return HIDDEN.some((re) => re.test(name))
}

const CODE_LANES = new Set(['csharp', 'typescript', 'typescriptreact', 'javascript', 'javascriptreact', 'rust', 'python', 'java', 'cpp', 'hlsl'])

interface Row {
  entry: DirEntry
  depth: number
  /** Folders above this row, outermost first. */
  ancestors: string[]
}

export function fileIcon(path: string): { icon: IconName; colour: string } {
  const lang = languageFor(path)
  if (CODE_LANES.has(lang.lspId)) return { icon: 'fileCode', colour: `var(--ed-lane-${lang.lane})` }
  if (lang.lspId === 'markdown' || lang.lspId === 'plaintext') return { icon: 'fileText', colour: 'var(--text-faint)' }
  return { icon: 'file', colour: `var(--ed-lane-${lang.lane})` }
}

function flatten(root: string, listings: Record<string, DirEntry[]>, expanded: Record<string, boolean>, showHidden: boolean): Row[] {
  const rows: Row[] = []
  const walk = (dir: string, depth: number, ancestors: string[]) => {
    for (const entry of listings[dir] ?? []) {
      if (!showHidden && !entry.isDir && isHiddenFile(entry.name)) continue
      rows.push({ entry, depth, ancestors })
      if (entry.isDir && expanded[entry.path]) walk(entry.path, depth + 1, [...ancestors, entry.path])
    }
  }
  walk(root, 0, [])
  return rows
}

/** Paths of every folder between the root and `file`, so the tree can open down to it. */
function foldersTo(root: string, file: string): string[] {
  const parts = relativePath(root, file).split(/[\\/]/).slice(0, -1)
  const out: string[] = []
  let dir = root
  for (const part of parts) {
    dir = joinPath(dir, part)
    out.push(dir)
  }
  return out
}

const parentOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '')

/** Asks for a name and makes a file or a folder in `dir`. The name may hold folders of its own: `ui/Button.tsx`. */
async function create(kind: 'file' | 'folder', dir: string) {
  const { root, expandTo, refreshTree, openFile } = useStore.getState()
  const where = root && !samePath(root, dir) ? relativePath(root, dir) : baseName(dir)
  const name = (await prompt({ title: kind === 'file' ? 'New file' : 'New folder', label: `Name, inside ${where}`, confirm: kind === 'file' ? 'Create file' : 'Create folder' }))?.trim()
  if (!name) return
  if (isAbsolute(name) || name.split(/[\\/]/).includes('..')) return toast('error', `“${name}” isn't a name inside ${where}.`)
  const path = joinPath(dir, name)
  try {
    if ((await ipc.pathState(path)) !== 'missing') return toast('error', `${name} already exists in ${where}.`)
    await (kind === 'file' ? ipc.createFile(path) : ipc.createDir(path))
  } catch (error) {
    return fail(error)
  }
  expandTo(root ? [dir, ...foldersTo(root, path)] : [dir])
  refreshTree()
  if (kind === 'file') void openFile(path)
}

async function rename(entry: DirEntry) {
  const name = (await prompt({ title: `Rename ${entry.name}`, label: 'New name', confirm: 'Rename', value: entry.name }))?.trim()
  if (!name || name === entry.name) return
  if (/[\\/]/.test(name)) return toast('error', 'A name can’t contain a slash.')
  const store = useStore.getState()
  const to = joinPath(parentOf(entry.path), name)
  try {
    // The tabs of what is being renamed reopen under the new name, from what is on disk.
    for (const [path, dirty] of Object.entries(store.dirty)) {
      if (dirty && (samePath(path, entry.path) || isInside(entry.path, path))) await saveFile(path)
    }
    await ipc.rename(entry.path, to)
  } catch (error) {
    return fail(error)
  }
  store.renamePath(entry.path, to)
}

async function remove(entry: DirEntry) {
  const sure = await confirm({
    title: `Delete ${entry.name}?`,
    message: entry.isDir ? `The folder and everything in it are deleted from disk. This can't be undone.` : `The file is deleted from disk. This can't be undone.`,
    confirm: entry.isDir ? 'Delete folder' : 'Delete file',
    danger: true
  })
  if (!sure) return
  try {
    await ipc.remove(entry.path)
  } catch (error) {
    return fail(error)
  }
  useStore.getState().removePath(entry.path)
}

function copyPath(path: string) {
  navigator.clipboard?.writeText(path).then(
    () => toast('ok', 'Path copied'),
    () => toast('error', 'The clipboard isn’t available here.')
  )
}

function entryMenu(entry: DirEntry): MenuEntry[] {
  const { root, openFile, moveToPane } = useStore.getState()
  const dir = entry.isDir ? entry.path : parentOf(entry.path)
  const open: MenuEntry[] = entry.isDir
    ? []
    : [
        { label: 'Open', icon: 'file', run: () => void openFile(entry.path) },
        { label: 'Open to the side', icon: 'splitRight', run: () => void openFile(entry.path).then((ok) => ok && moveToPane(entry.path, 1)) },
        'divider'
      ]
  const ref = `file:${entry.path}`
  const links: MenuEntry[] = entry.isDir ? [] : ['divider', { label: 'Link to…', icon: 'link', run: () => useLinkPicker.getState().open(ref) }, ...actionsFor(ref).filter((action) => action === 'divider' || action.label !== 'Open in Code')]
  return [
    ...open,
    { label: 'New file…', icon: 'plus', run: () => void create('file', dir) },
    { label: 'New folder…', icon: 'folder', run: () => void create('folder', dir) },
    'divider',
    { label: 'Rename…', icon: 'edit', run: () => void rename(entry) },
    { label: 'Copy path', icon: 'copy', run: () => copyPath(entry.path) },
    { label: 'Copy relative path', icon: 'copy', run: () => copyPath(relativePath(root, entry.path)) },
    { label: 'Show in file manager', icon: 'external', run: () => void ipc.openPath(dir).catch(fail) },
    { label: 'Open terminal here', icon: 'terminal', run: () => void openTerminal({ cwd: dir }) },
    ...links,
    'divider',
    { label: entry.isDir ? 'Delete folder' : 'Delete file', icon: 'trash', danger: true, run: () => void remove(entry) }
  ]
}

function Section({ title, count, open, onToggle, tools, children }: { title: string; count?: number; open: boolean; onToggle: () => void; tools?: ReactNode; children: ReactNode }) {
  return (
    <>
      <div className="nav-heading ed-nav-heading">
        <button className={`ed-nav-toggle${open ? ' open' : ''}`} onClick={onToggle} aria-expanded={open}>
          <Icon name="chevron" size={10} strokeWidth={2.4} />
          <span className="nav-label">{title}</span>
          {count !== undefined && count > 0 && <span className="ed-nav-count">{count}</span>}
        </button>
        {tools && <span className="ed-nav-tools">{tools}</span>}
      </div>
      {open && children}
    </>
  )
}

function OpenEditors() {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.active)
  const dirty = useStore((s) => s.dirty)
  const setActive = useStore((s) => s.setActive)
  if (tabs.length === 0) return <div className="ed-nav-empty">No files open</div>
  return (
    <div className="ed-tree">
      {tabs.map((t) => {
        const { icon, colour } = t.diff ? { icon: 'diff' as IconName, colour: 'var(--text-faint)' } : fileIcon(t.path)
        return (
          <div key={t.path} className={`ed-tree-row${t.path === active ? ' active' : ''}`} style={{ paddingLeft: BASE_PAD + 14 }} onClick={() => setActive(t.path)} title={t.path}>
            <Icon name={icon} size={14} style={{ color: colour }} className="ed-tree-icon" />
            <span className="ed-tree-name">{t.name}</span>
            {dirty[t.path] ? (
              <span className="ed-tree-dirty" title="Not saved" />
            ) : (
              <button
                className="ed-tree-close"
                title="Close"
                onClick={(e) => {
                  e.stopPropagation()
                  void closeTabSafely(t.path)
                }}
              >
                <Icon name="close" size={11} />
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

function FileTree({ root }: { root: string }) {
  const expanded = useStore((s) => s.expanded)
  const toggleDir = useStore((s) => s.toggleDir)
  const expandTo = useStore((s) => s.expandTo)
  const openFile = useStore((s) => s.openFile)
  const active = useStore((s) => s.active)
  const showHidden = useStore((s) => s.showHidden)
  const treeVersion = useStore((s) => s.treeVersion)
  const [listings, setListings] = useState<Record<string, DirEntry[]>>({})
  const [focus, setFocus] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Each open folder is listed once per folder and per refresh. What is already shown stays until its new
  // listing arrives, so the tree doesn't blink when a file is created, renamed or deleted.
  const listed = useRef<Record<string, string>>({})
  useEffect(() => {
    setListings({})
    listed.current = {}
  }, [root])

  useEffect(() => {
    const stamp = `${treeVersion}`
    for (const dir of [root, ...Object.keys(expanded).filter((p) => expanded[p])]) {
      if (listed.current[dir] === stamp) continue
      listed.current[dir] = stamp
      ipc
        .listDir(dir)
        .then((entries) => setListings((l) => ({ ...l, [dir]: entries })))
        .catch(() => setListings((l) => ({ ...l, [dir]: [] })))
    }
  }, [root, expanded, treeVersion])

  // Follow the active editor: open the folders down to it and scroll it into view.
  useEffect(() => {
    if (!active || relativePath(root, active) === active) return
    expandTo(foldersTo(root, active))
    setFocus(active)
  }, [active, root, expandTo])

  const rows = useMemo(() => flatten(root, listings, expanded, showHidden), [root, listings, expanded, showHidden])

  // Changed files take their git colour, and folders holding changes a softer one, as in Rider.
  const repo = useGit((s) => s.repo)
  const gitFiles = useGit((s) => s.status?.files)
  const gitMarks = useMemo(() => {
    const files = new Map<string, string>()
    const dirs = new Set<string>()
    for (const f of gitFiles ?? []) {
      const rel = f.path.toLowerCase()
      files.set(rel, f.status)
      for (let i = rel.lastIndexOf('/'); i > 0; i = rel.lastIndexOf('/', i - 1)) dirs.add(rel.slice(0, i))
    }
    return { files, dirs }
  }, [gitFiles])
  const gitClass = (path: string, isDir: boolean) => {
    const rel = repo ? repoRelative(repo, path)?.toLowerCase() : null
    if (!rel) return ''
    if (isDir) return gitMarks.dirs.has(rel) ? ' git-dir' : ''
    const status = gitMarks.files.get(rel)
    return status ? ` git-${status}` : ''
  }
  const activeParent = active ? parentOf(active) : null

  useEffect(() => {
    if (!focus) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(focus)}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [focus, rows])

  const activate = useCallback(
    (row: Row) => {
      setFocus(row.entry.path)
      if (row.entry.isDir) toggleDir(row.entry.path)
      else void openFile(row.entry.path)
    },
    [toggleDir, openFile]
  )

  const onKeyDown = (e: KeyboardEvent) => {
    const index = rows.findIndex((r) => r.entry.path === focus)
    const row = rows[index]
    const move = (i: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, i))]
      if (next) setFocus(next.entry.path)
    }
    if (e.key === 'ArrowDown') move(index + 1)
    else if (e.key === 'ArrowUp') move(index < 0 ? 0 : index - 1)
    else if (e.key === 'Home') move(0)
    else if (e.key === 'End') move(rows.length - 1)
    else if (e.key === 'ArrowRight' && row?.entry.isDir) {
      if (!expanded[row.entry.path]) toggleDir(row.entry.path)
      else move(index + 1)
    } else if (e.key === 'ArrowLeft' && row) {
      if (row.entry.isDir && expanded[row.entry.path]) toggleDir(row.entry.path)
      else if (row.ancestors.length) setFocus(row.ancestors[row.ancestors.length - 1])
    } else if ((e.key === 'Enter' || e.key === ' ') && row) activate(row)
    else if (e.key === 'F2' && row) void rename(row.entry)
    else if (e.key === 'Delete' && row) void remove(row.entry)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  const rowMenu = (e: MouseEvent, entry: DirEntry) => {
    setFocus(entry.path)
    menuAt(e, entryMenu(entry))
  }

  if (rows.length === 0 && listings[root]) return <div className="ed-nav-empty">This folder is empty</div>
  return (
    <div className="ed-tree" ref={listRef} tabIndex={0} onKeyDown={onKeyDown} role="tree" aria-label="Files">
      {rows.map((row) => {
        const { entry, depth, ancestors } = row
        const open = entry.isDir && !!expanded[entry.path]
        const isActive = !!active && samePath(active, entry.path)
        const { icon, colour } = entry.isDir ? { icon: (open ? 'folderOpen' : 'folder') as IconName, colour: 'var(--text-faint)' } : fileIcon(entry.path)
        return (
          <div
            key={entry.path}
            data-path={entry.path}
            role="treeitem"
            aria-expanded={entry.isDir ? open : undefined}
            aria-selected={isActive}
            className={`ed-tree-row${entry.isDir ? ' dir' : ''}${isActive ? ' active' : ''}${focus === entry.path ? ' focused' : ''}${gitClass(entry.path, entry.isDir)}`}
            style={{ paddingLeft: BASE_PAD + depth * INDENT }}
            onClick={() => activate(row)}
            onContextMenu={(e) => rowMenu(e, entry)}
            title={entry.path}
          >
            {ancestors.map((dir, level) => (
              <span key={dir} className={`ed-tree-guide${activeParent && samePath(dir, activeParent) ? ' lit' : ''}`} style={{ left: BASE_PAD + level * INDENT + 6 }} />
            ))}
            <span className={`ed-tree-chev${open ? ' open' : ''}`}>{entry.isDir && <Icon name="chevron" size={10} strokeWidth={2.4} />}</span>
            <Icon name={icon} size={14} style={{ color: colour }} className="ed-tree-icon" />
            <span className="ed-tree-name">{entry.name}</span>
          </div>
        )
      })}
    </div>
  )
}

function NoFolder() {
  const projects = useStore((s) => s.projects)
  const recent = useStore((s) => s.recent).filter((path) => !projects.some((p) => samePath(p, path)))
  return (
    <>
      <button className="nav-item" onClick={() => void pickFolder()}>
        <Icon name="folderOpen" size={16} />
        Open folder…
      </button>
      {projects.length > 0 && <div className="nav-heading">Projects</div>}
      {projects.length > 0 && (
        <div role="listbox" aria-label="Projects" className="ed-project-list">
          {projects.map((path) => (
            <ProjectRow key={path} path={path} current={false} />
          ))}
        </div>
      )}
      {recent.length > 0 && <div className="nav-heading">Recent folders</div>}
      {recent.map((path) => (
        <button key={path} className="nav-item" title={path} onClick={() => void openFolderSafely(path)}>
          <Icon name="folder" size={16} />
          <span className="nav-label">{baseName(path)}</span>
        </button>
      ))}
    </>
  )
}

/** The Code module's part of the sidebar: the open folder's files, and the files open in tabs. */
export function Explorer() {
  const root = useStore((s) => s.root)
  const tabCount = useStore((s) => s.tabs.length)
  const [openEditors, setOpenEditors] = useState(true)
  const [files, setFiles] = useState(true)

  if (!root) {
    return (
      <div className="ed-root ed-nav">
        <NoFolder />
      </div>
    )
  }

  const folderMenu = (e: MouseEvent) => {
    const { showHidden, setShowHidden, refreshTree } = useStore.getState()
    menuAt(e, [
      { label: 'Switch project…', icon: 'folder', run: openProjectSwitcher },
      { label: 'Open another folder…', icon: 'folderOpen', run: () => void pickFolder() },
      'divider',
      { label: showHidden ? 'Hide project noise (.meta, .csproj, logs)' : 'Show hidden files', icon: 'eye', run: () => setShowHidden(!showHidden) },
      { label: 'Refresh', icon: 'refresh', run: refreshTree },
      { label: 'Copy path', icon: 'copy', run: () => copyPath(root) },
      { label: 'Show in file manager', icon: 'external', run: () => void ipc.openPath(root).catch(fail) },
      'divider',
      { label: 'Close folder', icon: 'close', run: () => void closeFolderSafely() }
    ])
  }

  return (
    <div className="ed-root ed-nav">
      <ProjectSwitcher />
      <Section title="Open editors" count={tabCount} open={openEditors} onToggle={() => setOpenEditors((o) => !o)}>
        <OpenEditors />
      </Section>
      <Section
        title={baseName(root)}
        open={files}
        onToggle={() => setFiles((o) => !o)}
        tools={
          <>
            <button className="icon-btn" title="New file" onClick={() => void create('file', root)}>
              <Icon name="plus" size={13} />
            </button>
            <button className="icon-btn" title="New folder" onClick={() => void create('folder', root)}>
              <Icon name="folder" size={13} />
            </button>
            <button className="icon-btn" title="Folder actions" onClick={folderMenu}>
              <Icon name="more" size={13} />
            </button>
          </>
        }
      >
        <FileTree root={root} />
      </Section>
    </div>
  )
}
