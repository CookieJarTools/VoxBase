import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../../../shell/Icon'
import { confirm, fail, menuAt, useShell } from '../../../shell/store'
import { openFolderSafely } from '../editor/autoSave'
import { closeFolderSafely } from '../keymap/actions'
import { ipc } from '../lib/ipc'
import { baseName, samePath } from '../lib/paths'
import { useStore } from '../store/store'
import { closeProjectTerminals } from '../terminal/terminals'
import { pickFolder } from './Welcome'

/**
 * The project switcher: the open folder's name at the top of the sidebar, and under it the list of projects
 * kept between launches. Picking one swaps the file tree, the tabs (each project keeps its own, see
 * editor/session.ts), the git branch and the terminals.
 */

/** Opens a project from the list. One whose folder has gone is offered for removal instead. */
export async function switchProject(path: string) {
  const { root, setProjectPicker } = useStore.getState()
  setProjectPicker(false)
  if (root && samePath(root, path)) return
  try {
    if ((await ipc.pathState(path)) === 'missing') {
      const remove = await confirm({ title: `${baseName(path)} isn't there`, message: `${path} has been moved or deleted. Remove it from the project list?`, confirm: 'Remove from list' })
      if (remove) await removeProject(path)
      return
    }
    useShell.getState().setModule('editor')
    await openFolderSafely(path)
  } catch (error) {
    fail(error)
  }
}

/** Takes a project off the list and stops its terminals. The open project closes first; its files stay on disk. */
export async function removeProject(path: string) {
  const root = useStore.getState().root
  if (root && samePath(root, path)) await closeFolderSafely()
  closeProjectTerminals(path)
  useStore.getState().removeProject(path)
}

/** Opens the switcher from a shortcut or the palette, bringing the sidebar back if it was hidden. */
export function openProjectSwitcher() {
  const shell = useShell.getState()
  if (shell.module !== 'editor') shell.setModule('editor')
  if (shell.sidebarHidden) shell.toggleSidebar()
  useStore.getState().setProjectPicker(true)
}

/** `~/Dev/CubeGame` → `~/Dev`: tells apart two projects with the same name. */
function parentOf(path: string): string {
  return path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '') || path
}

function projectMenu(e: MouseEvent, path: string) {
  menuAt(e, [
    { label: 'Open', icon: 'folderOpen', run: () => void switchProject(path) },
    { label: 'Show in file manager', icon: 'external', run: () => void ipc.openPath(path).catch(fail) },
    { label: 'Copy path', icon: 'copy', run: () => void navigator.clipboard?.writeText(path) },
    'divider',
    { label: 'Remove from list', icon: 'close', danger: true, run: () => void removeProject(path) }
  ])
}

/** A project in a list: click to open it, × (or right-click) to remove it. */
export function ProjectRow({ path, current, highlighted, onHover }: { path: string; current: boolean; highlighted?: boolean; onHover?: () => void }) {
  return (
    <div
      role="option"
      aria-selected={current}
      className={`ed-project-row${current ? ' current' : ''}${highlighted ? ' highlighted' : ''}`}
      title={path}
      onClick={() => void switchProject(path)}
      onContextMenu={(e) => projectMenu(e, path)}
      onMouseMove={onHover}
    >
      <Icon name={current ? 'check' : 'folder'} size={14} className="ed-project-icon" />
      <span className="ed-project-name">{baseName(path)}</span>
      <span className="ed-project-path">
        <bdi>{parentOf(path)}</bdi>
      </span>
      <button
        className="ed-project-remove"
        title="Remove from list"
        aria-label={`Remove ${baseName(path)} from the list`}
        onClick={(e) => {
          e.stopPropagation()
          void removeProject(path)
        }}
      >
        <Icon name="close" size={11} />
      </button>
    </div>
  )
}

function Popover({ anchor }: { anchor: HTMLElement }) {
  const projects = useStore((s) => s.projects)
  const root = useStore((s) => s.root)
  const close = () => useStore.getState().setProjectPicker(false)
  const [at, setAt] = useState(() => Math.max(0, projects.findIndex((p) => !!root && samePath(p, root))))
  const [position, setPosition] = useState<{ left: number; top: number; width: number } | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const restore = useRef(document.activeElement)

  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect()
    setPosition({ left: rect.left, top: rect.bottom + 4, width: Math.max(rect.width, 240) })
  }, [anchor])

  // Hidden until placed, and a hidden list can't take focus.
  useEffect(() => {
    if (position) list.current?.focus()
  }, [position])

  useEffect(() => {
    const focused = restore.current
    return () => {
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus()
    }
  }, [])

  // Rows run: the projects, then "Open folder…" and "New project…".
  const count = projects.length + 2
  const choose = (index: number) => {
    if (index < projects.length) return void switchProject(projects[index])
    close()
    if (index === projects.length) void pickFolder()
    else useStore.getState().setWizardOpen(true)
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowDown') setAt((i) => (i + 1) % count)
    else if (e.key === 'ArrowUp') setAt((i) => (i - 1 + count) % count)
    else if (e.key === 'Home') setAt(0)
    else if (e.key === 'End') setAt(count - 1)
    else if (e.key === 'Enter') choose(at)
    else if (e.key === 'Delete' && at < projects.length) {
      void removeProject(projects[at])
      setAt((i) => Math.max(0, Math.min(i, projects.length - 2)))
    } else return
    e.preventDefault()
    e.stopPropagation()
  }

  return createPortal(
    <div className="menu-layer" onMouseDown={close} onContextMenu={(e) => (e.preventDefault(), close())}>
      <div
        ref={list}
        role="listbox"
        aria-label="Projects"
        tabIndex={-1}
        className="menu ed-projects"
        style={position ?? { visibility: 'hidden' }}
        onMouseDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        {projects.length > 0 && <div className="ed-projects-heading">Projects</div>}
        {projects.map((path, index) => (
          <ProjectRow key={path} path={path} current={!!root && samePath(root, path)} highlighted={index === at} onHover={() => setAt(index)} />
        ))}
        {projects.length > 0 && <div className="menu-divider" />}
        <button className={`menu-item${at === projects.length ? ' highlighted' : ''}`} onMouseMove={() => setAt(projects.length)} onClick={() => choose(projects.length)}>
          <Icon name="folderOpen" size={14} /> Open folder…
        </button>
        <button className={`menu-item${at === projects.length + 1 ? ' highlighted' : ''}`} onMouseMove={() => setAt(projects.length + 1)} onClick={() => choose(projects.length + 1)}>
          <Icon name="plus" size={14} /> New project…
        </button>
      </div>
    </div>,
    document.body
  )
}

/** The button at the top of the Code sidebar that names the open project and opens the list. */
export function ProjectSwitcher() {
  const root = useStore((s) => s.root)
  const open = useStore((s) => s.projectPicker)
  // A state rather than a ref, so the list opens even when the button arrives in the same render.
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  return (
    <>
      <button
        ref={setAnchor}
        className={`nav-item ed-project-switcher${open ? ' open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={root ? `${root}\nSwitch project` : 'Open a project'}
        onClick={() => useStore.getState().setProjectPicker(!open)}
      >
        <Icon name="folder" size={15} />
        <span className="nav-label">{root ? baseName(root) : 'No project open'}</span>
        <Icon name="chevronDown" size={13} className="ed-project-chevron" />
      </button>
      {open && anchor && <Popover anchor={anchor} />}
    </>
  )
}
