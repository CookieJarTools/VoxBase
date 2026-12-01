import { actionsFor } from '../../shell/links'
import type { PaletteCommand } from '../../shell/modules'
import { showGit, useGit, type View } from './store'

/** The module's entries in the shell's palette. Each brings Git to the front before it acts. */
export function commands(): PaletteCommand[] {
  const git = useGit.getState()
  // The module may never have been opened: let it load its settings before acting, or the repository it
  // reopens on its own would replace what was just asked for.
  const run = (action: () => unknown) => () => {
    showGit()
    void git.init().then(action)
  }
  const list: PaletteCommand[] = [
    { label: 'Git: Open repository…', hint: 'Ctrl O', icon: 'folderOpen', run: run(git.openDialog) },
    { label: 'Git: Clone repository…', hint: 'Ctrl Shift O', icon: 'download', run: run(() => git.openDialogFor({ kind: 'clone' })) },
    { label: 'Git: New repository…', hint: 'Ctrl Shift N', icon: 'plus', run: run(() => git.openDialogFor({ kind: 'newRepo' })) },
    { label: git.noobMode ? 'Git: Turn off Minimal Mode' : 'Git: Turn on Minimal Mode', hint: 'Ctrl Shift M', icon: 'sparkle', run: run(() => git.setNoobMode(!git.noobMode)) },
    { label: git.gitFriend ? 'Git: Hide the git friend' : 'Git: Show the git friend', icon: 'eye', run: run(() => git.setGitFriend(!git.gitFriend)) },
    { label: 'Git: New workspace…', icon: 'layers', run: run(git.createWorkspace) }
  ]
  for (const workspace of git.workspaces) {
    if (workspace.id !== git.activeWorkspaceId) list.push({ label: `Git: Switch to workspace ${workspace.name}`, hint: 'workspace', icon: 'layers', run: run(() => git.switchWorkspace(workspace.id)) })
  }

  if (git.repo) {
    const head = git.repo.head
    const go = (view: View, label: string, hint: string, icon: PaletteCommand['icon'] = 'arrowRight'): PaletteCommand => ({
      label,
      hint,
      icon,
      // The screens belong to full mode.
      run: run(() => {
        if (git.noobMode) git.setNoobMode(false)
        git.setView(view)
      })
    })
    list.push(
      { label: 'Git: Fetch all remotes', hint: 'Ctrl Shift F', icon: 'download', run: run(git.fetch) },
      ...(head.upstream ? [{ label: 'Git: Pull', hint: 'Ctrl Shift L', icon: 'arrowDown', run: run(git.pull) } as PaletteCommand] : []),
      ...(head.branch ? [{ label: 'Git: Push', hint: 'Ctrl Shift U', icon: 'arrowUp', run: run(git.push) } as PaletteCommand] : []),
      { label: 'Git: Refresh', hint: 'F5', icon: 'refresh', run: run(git.refresh) },
      { label: 'Git: Stash changes', icon: 'layers', run: run(() => git.stashChanges()) },
      { label: 'Git: Create branch', icon: 'branch', run: run(() => git.newBranch()) },
      go('history', 'Git: Go to History', 'H'),
      go('changes', 'Git: Go to Changes', 'C'),
      go('stashes', 'Git: Go to Stashes', 'S'),
      go('rebase', 'Git: Interactive rebase', 'R', 'merge'),
      go('worktrees', 'Git: Go to Worktrees', 'W', 'worktree'),
      go('lfs', 'Git: Go to LFS', 'L', 'database'),
      ...(git.mergeState ? [go('conflicts', 'Git: Resolve conflicts', 'X', 'alert')] : []),
      { label: 'Git: New worktree…', icon: 'worktree', run: run(() => git.openDialogFor({ kind: 'worktree' })) },
      { label: 'Git: Search commits', hint: 'Ctrl F', icon: 'search', run: run(git.focusSearch) },
      { label: git.drawerOpen ? 'Git: Hide the git log' : 'Git: Show the git log', hint: 'Ctrl `', icon: 'terminal', run: run(() => git.toggleDrawer()) }
    )
    if (head.hash) list.push({ label: 'Git: Reword the last commit', icon: 'edit', run: run(() => git.rewordCommit('HEAD')) })
    if (head.branch) list.push({ label: `Git: Create pull request for ${head.branch}`, icon: 'external', run: run(() => git.createPrFor(head.branch ?? '')) })
    if (git.mergeState) {
      const verb = git.mergeState.kind === 'rebase' ? 'rebase' : 'merge'
      list.push({ label: `Git: Continue the ${verb}`, icon: 'play', run: run(git.continueMerge) }, { label: `Git: Abort the ${verb}`, icon: 'stop', run: run(git.abortMerge) })
    }
    if (git.selectedFile) {
      const file = git.selectedFile.file
      list.push({ label: `Git: File history of ${file}`, hint: 'log and blame', icon: 'clock', run: run(() => git.openFileHistory(file)) })
    }
    // What the other modules can do with this repository, such as opening it in Code.
    for (const action of actionsFor(`repo:${git.repo.path}`)) {
      if (action !== 'divider') list.push({ label: `Git: ${action.label} (${git.repo.name})`, icon: action.icon ?? 'arrowRight', run: action.run })
    }
    for (const ref of git.refs) {
      if (ref.type !== 'localBranch' || ref.current) continue
      list.push({ label: `Git: Check out ${ref.name}`, hint: 'branch', icon: 'branch', run: run(() => git.checkout(ref.name)) })
      if (head.branch) list.push({ label: `Git: Merge ${ref.name} into ${head.branch}`, hint: 'branch', icon: 'merge', run: run(() => git.merge(ref.name)) })
    }
  }

  for (const repo of git.recent) {
    if (repo.path === git.repo?.path) continue
    list.push({ label: `Git: Open ${repo.name}`, hint: repo.path, icon: 'folder', run: run(() => git.openPath(repo.path)) })
  }
  return list
}

/** Shortcuts while Git is in front. Single letters only arrive when no text field has the keyboard. */
export function onKey(event: KeyboardEvent): boolean {
  const git = useGit.getState()
  const ctrl = event.ctrlKey || event.metaKey
  const key = event.key.toLowerCase()
  // A dialog of the module's own has the keyboard while it is up.
  if (event.altKey || git.dialog) return false

  if (ctrl && !event.shiftKey && key === 'o') return (void git.openDialog(), true)
  if (ctrl && event.shiftKey && key === 'o') return (git.openDialogFor({ kind: 'clone' }), true)
  if (ctrl && event.shiftKey && key === 'n') return (git.openDialogFor({ kind: 'newRepo' }), true)
  if (ctrl && event.shiftKey && key === 'm') return (git.setNoobMode(!git.noobMode), true)
  if (!git.repo) return false

  if (ctrl && event.shiftKey) {
    if (key === 'f') return (void git.fetch(), true)
    if (key === 'l') return (git.repo.head.upstream ? void git.pull() : undefined, true)
    if (key === 'u') return (git.repo.head.branch ? void git.push() : undefined, true)
    return false
  }
  if (ctrl) {
    if (key === 'f') return (git.focusSearch(), true)
    if (key === 'r') return (void git.refresh(), true)
    if (key === '`') return (git.toggleDrawer(), true)
    return false
  }
  if (event.shiftKey) return false
  if (key === 'f5') return (void git.refresh(), true)
  // Minimal Mode has one screen.
  if (git.noobMode) return false
  if (key === 'h') return (git.setView('history'), true)
  if (key === 'c') return (git.setView('changes'), true)
  if (key === 's') return (git.setView('stashes'), true)
  if (key === 'r') return (git.setView('rebase'), true)
  if (key === 'w') return (git.setView('worktrees'), true)
  if (key === 'l') return (git.setView('lfs'), true)
  if (key === 'x' && git.mergeState) return (git.setView('conflicts'), true)
  if (key === '/') return (git.focusSearch(), true)
  return false
}
