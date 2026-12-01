import { open } from '@tauri-apps/plugin-dialog'
import { inTauri } from '../../../lib/backend'
import { prompt } from '../../../shell/store'
import { ipc } from '../lib/ipc'
import { baseName } from '../lib/paths'
import { useStore } from '../store/store'
import { getView } from './views'

/** "Compare with…" actions: the active file against the clipboard or another file. */

function activeFile(): { path: string; text: string } | null {
  const path = useStore.getState().active
  const view = path ? getView(path) : null
  return path && view ? { path, text: view.state.doc.toString() } : null
}

export async function compareWithClipboard() {
  const file = activeFile()
  if (!file) return useStore.getState().toast('Open a file to compare first.')
  const clip = await navigator.clipboard.readText().catch(() => '')
  if (!clip) return useStore.getState().toast('The clipboard has no text to compare with.')
  useStore.getState().openDiff(`clip:${file.path}`, `${baseName(file.path)} ↔ clipboard`, {
    leftTitle: baseName(file.path),
    left: file.text,
    rightTitle: 'Clipboard',
    right: clip,
    path: file.path
  })
}

export async function compareWithFile() {
  const file = activeFile()
  if (!file) return useStore.getState().toast('Open a file to compare first.')
  const title = `Compare ${baseName(file.path)} with…`
  // The file dialog only exists inside the window; a browser tab asks for the path instead.
  const picked = inTauri
    ? await open({ title, defaultPath: useStore.getState().root ?? undefined })
    : await prompt({ title, label: 'File path', confirm: 'Compare files' })
  if (typeof picked !== 'string' || !picked.trim()) return
  const other = getView(picked)?.state.doc.toString() ?? (await ipc.readText(picked).catch((e) => (useStore.getState().toast(e, 'error'), null)))
  if (other === null) return
  useStore.getState().openDiff(`file:${file.path}|${picked}`, `${baseName(file.path)} ↔ ${baseName(picked)}`, {
    leftTitle: file.path,
    left: file.text,
    rightTitle: picked,
    right: other,
    path: file.path
  })
}
