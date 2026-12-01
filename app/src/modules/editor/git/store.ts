import { create } from 'zustand'
import { openRef } from '../../../shell/links'
import { useStore } from '../store/store'
import { onFileSaved } from '../editor/actions'
import { parseStatus, repoRelative, tryGit, type GitFile, type GitStatus } from './git'

/**
 * The project's git repository as the editor needs it: where it is, the branch and which files have changed,
 * kept fresh as files save and VoxBase regains focus. Committing, pushing, pulling and switching branch are
 * the Git module's; the status bar and the "Commit…" action jump there (see `openInGit`).
 */

interface GitState {
  /** Repository root on disk, or null when the project isn't in one. */
  repo: string | null
  status: GitStatus | null
  /** Bumped when HEAD moves, so editors reload what they compare against. */
  headVersion: number
}

export const useGit = create<GitState>(() => ({ repo: null, status: null, headVersion: 0 }))

let refreshing: Promise<void> | null = null
let again = false

/** Re-reads `git status`. Calls while one is running collapse into one more run. */
export function refreshGit(): Promise<void> {
  if (refreshing) {
    again = true
    return refreshing
  }
  refreshing = (async () => {
    do {
      again = false
      const repo = useGit.getState().repo
      if (!repo) break
      const raw = await tryGit(repo, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'])
      if (raw === null || useGit.getState().repo !== repo) break
      const status = parseStatus(raw)
      const prev = useGit.getState().status
      useGit.setState((s) => ({ status, headVersion: prev && prev.oid !== status.oid ? s.headVersion + 1 : s.headVersion }))
    } while (again)
  })().finally(() => {
    refreshing = null
  })
  return refreshing
}

/** Finds the repository the project lives in (if any) and reads its status. */
export async function openRepo(root: string | null) {
  useGit.setState({ repo: null, status: null })
  if (!root) return
  const top = await tryGit(root, ['rev-parse', '--show-toplevel'])
  if (!top || useStore.getState().root !== root) return
  const repo = top.trim().split('/').join(root.includes('\\') ? '\\' : '/')
  useGit.setState((s) => ({ repo, headVersion: s.headVersion + 1 }))
  await refreshGit()
}

let installed = false

/** Keeps the status fresh: on save, when VoxBase gets focus back, and when the folder changes. */
export function installGit() {
  if (installed) return
  installed = true
  onFileSaved(() => void refreshGit())
  window.addEventListener('focus', () => void refreshGit())
  let root = useStore.getState().root
  void openRepo(root)
  useStore.subscribe((s) => {
    if (s.root === root) return
    root = s.root
    void openRepo(root)
  })
}

/** The status of an open file, by its path on disk. */
export function fileStatus(path: string): GitFile | null {
  const { repo, status } = useGit.getState()
  if (!repo || !status) return null
  const rel = repoRelative(repo, path)
  return rel === null ? null : (status.files.find((f) => f.path === rel) ?? null)
}

/** A file's text in the last commit, or null when it's new (or outside the repository). */
export async function headText(path: string): Promise<string | null> {
  const repo = useGit.getState().repo
  const rel = repo ? repoRelative(repo, path) : null
  if (!repo || !rel) return null
  return tryGit(repo, ['show', `HEAD:${rel}`])
}

/** Shows the open folder's repository in the Git module, which resolves a folder inside one to it. */
export function openInGit() {
  const root = useStore.getState().root
  if (!root) return useStore.getState().toast('Open a folder first.')
  void openRef(`repo:${root}`).catch((error) => useStore.getState().toast(error, 'error'))
}
