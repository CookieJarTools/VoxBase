import { listen } from '../../../lib/backend'
import { useShell } from '../../../shell/store'
import { ipc, type OpenArgs } from './ipc'
import { joinPath, samePath } from './paths'
import { useStore } from '../store/store'
import { revealLine } from '../editor/views'

/**
 * Folders and files VoxBase was asked to open: at start-up (`voxbase <folder> <file>:<line>:<col>`), and when
 * it's launched again while already open (from Unity, or a file manager), which the single-instance plugin
 * forwards as an `editor-open-args` event instead of opening a second window.
 */

/** Splits `F:\Game\Player.cs:42:7` into the path and its 1-based line and column (0 when not given). */
export function parseFileArg(arg: string): { path: string; line: number; col: number } {
  const numbers: number[] = []
  let rest = arg
  while (numbers.length < 2) {
    const match = /^(.{2,}):(\d+)$/.exec(rest)
    if (!match) break
    numbers.push(Number(match[2]))
    rest = match[1]
  }
  if (numbers.length === 1) return { path: rest, line: numbers[0], col: 0 }
  if (numbers.length === 2) return { path: rest, line: numbers[1], col: numbers[0] }
  return { path: arg, line: 0, col: 0 }
}

/** Markers of a project's top folder: a Unity project, or a git repository. */
const PROJECT_MARKERS = [['ProjectSettings', 'ProjectVersion.txt'], ['.git']]

/**
 * The project a file belongs to, found by looking upwards from it. Used when VoxBase is given
 * just a file, as Unity does for projects without the editor's package.
 */
async function projectFor(file: string): Promise<string | null> {
  let dir = parentOf(file)
  for (let depth = 0; dir && depth < 12; depth++, dir = parentOf(dir)) {
    for (const marker of PROJECT_MARKERS) {
      if ((await ipc.pathState(marker.reduce(joinPath, dir))) !== 'missing') return dir
    }
  }
  return null
}

function parentOf(path: string): string | null {
  const cut = path.replace(/[\\/]+$/, '').search(/[\\/][^\\/]*$/)
  return cut > 0 ? path.slice(0, cut) : null
}

export async function openArgs({ folder, files }: OpenArgs) {
  if (!folder && files.length === 0) return
  useShell.getState().setModule('editor')
  const store = useStore.getState()
  if (!folder && files.length && !(store.root && files[0].path.toLowerCase().startsWith(store.root.toLowerCase()))) {
    folder = await projectFor(files[0].path)
  }
  if (folder && !(store.root && samePath(store.root, folder))) store.openFolder(folder)
  for (const file of files) {
    if (!(await useStore.getState().openFile(file.path))) continue
    if (file.line > 0) revealLine(file.path, file.line, Math.max(0, file.col - 1))
  }
}

let installed = false

export function installOpenArgs() {
  if (installed) return
  installed = true
  void ipc.startupArgs().then(openArgs, () => {})
  listen<OpenArgs>('editor-open-args', (args) => void openArgs(args))
}
