// How the rest of VoxBase reaches into Git, and what Git offers to do with the other modules' things.

import { describeRef, links, registerAction, registerLinkKind, registerMentions, splitRef, type LinkInfo } from '../../shell/links'
import { toast } from '../../shell/store'
import * as branchops from './git/branchops'
import { baseName, gitExec } from './git/exec'
import { sanitizeBranchName } from './lib/branchname'
import { showGit, useGit } from './store'

/** A commit is `commit:<repository path>@<hash>`. */
export const commitRef = (repo: string, hash: string) => `commit:${repo}@${hash}`

/** A branch is `branch:<repository path>@<name>`. */
export const branchRef = (repo: string, name: string) => `branch:${repo}@${name}`

function splitCommit(id: string): [repo: string, hash: string] {
  const at = id.lastIndexOf('@')
  return [id.slice(0, at), id.slice(at + 1)]
}

const commitInfo = (repo: string, hash: string, subject: string): LinkInfo => ({ ref: commitRef(repo, hash), title: subject, hint: `${baseName(repo)} · ${hash.slice(0, 7)}`, icon: 'commit' })

async function openRepository(path: string) {
  showGit()
  const git = useGit.getState()
  await git.init()
  if (useGit.getState().repo?.path !== path) await git.openPath(path)
}

registerLinkKind({
  kind: 'commit',
  label: 'Commits',
  icon: 'commit',
  describe: async (id) => {
    const [repo, hash] = splitCommit(id)
    const shown = await gitExec(repo, ['show', '-s', '--format=%s', hash])
    return shown.code === 0 ? commitInfo(repo, hash, shown.stdout.trim()) : null
  },
  open: async (id) => {
    const [repo, hash] = splitCommit(id)
    await openRepository(repo)
    useGit.getState().focusCommit(hash)
  },
  // Commits of the repository that is open, newest first.
  search: async (query) => {
    const { repo, commits } = useGit.getState()
    if (!repo) return []
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return commits
      .filter((commit) => words.every((word) => `${commit.hash} ${commit.subject}`.toLowerCase().includes(word)))
      .slice(0, 10)
      .map((commit) => commitInfo(repo.path, commit.hash, commit.subject))
  }
})

const branchInfo = (repo: string, name: string, gone = false): LinkInfo => ({ ref: branchRef(repo, name), title: name, hint: gone ? `${baseName(repo)} · deleted` : baseName(repo), icon: 'branch', faded: gone })

registerLinkKind({
  kind: 'branch',
  label: 'Branches',
  icon: 'branch',
  // A branch that has been deleted since is still described, faded: the link says what it was about.
  describe: async (id) => {
    const [repo, name] = splitCommit(id)
    const found = await gitExec(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], undefined, { silent: true })
    return branchInfo(repo, name, found.code !== 0)
  },
  open: async (id) => {
    const [repo, name] = splitCommit(id)
    await openRepository(repo)
    const tip = useGit.getState().refs.find((ref) => ref.type === 'localBranch' && ref.name === name)
    if (!tip) throw new Error(`The branch ${name} no longer exists in ${baseName(repo)}`)
    useGit.getState().focusCommit(tip.hash)
  },
  // Local branches of the repository that is open.
  search: async (query) => {
    const { repo, refs } = useGit.getState()
    if (!repo) return []
    const wanted = query.trim().toLowerCase()
    return refs
      .filter((ref) => ref.type === 'localBranch' && ref.name.toLowerCase().includes(wanted))
      .slice(0, 10)
      .map((ref) => branchInfo(repo.path, ref.name))
  }
})

registerLinkKind({
  kind: 'repo',
  label: 'Repositories',
  icon: 'branch',
  describe: async (id) => ({ ref: `repo:${id}`, title: baseName(id), hint: id, icon: 'branch' }),
  open: (id) => openRepository(id)
})

// Commits whose message names an issue key, in every repository that is open.
registerMentions({
  label: 'Commits',
  find: async (text) => {
    const found: LinkInfo[] = []
    for (const repo of useGit.getState().openRepos) {
      const log = await gitExec(repo.path, ['log', '--all', '-n', '20', '--fixed-strings', `--grep=${text}`, '--format=%H%x00%s'])
      if (log.code !== 0) continue
      const whole = new RegExp(`(?<![A-Za-z0-9])${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`)
      for (const line of log.stdout.split('\n')) {
        const [hash, subject] = line.split('\0')
        // `--grep` also matches the body; the subject is what is shown, so it is all that is checked here.
        if (hash && subject !== undefined && (whole.test(subject) || !subject.includes(text))) found.push(commitInfo(repo.path, hash, subject))
      }
    }
    return found
  }
})

registerAction(['issue'], {
  label: 'Start a branch for this issue',
  icon: 'branch',
  run: async (id) => {
    const repo = useGit.getState().repo
    if (!repo) throw new Error('Open a repository in Git first, then try again')
    const issue = await describeRef(`issue:${id}`)
    if (!issue) throw new Error('That issue no longer exists')
    // "VOX-12 Fix the board" becomes vox-12-fix-the-board.
    const name = sanitizeBranchName(issue.title.toLowerCase()).slice(0, 60).replace(/-+$/, '')
    await branchops.createBranch(repo.path, name)
    await links.add(`issue:${id}`, branchRef(repo.path, name))
    await links.add(`issue:${id}`, `repo:${repo.path}`)
    await useGit.getState().refresh()
    toast('ok', `Created the branch ${name} in ${repo.name} and switched to it`)
  }
})

registerAction(['project', 'folder'], {
  label: 'Open in Git',
  icon: 'branch',
  run: (id) => openRepository(id)
})

export { splitRef }
