import { call } from '../../../lib/backend'
import type { GithubOwners, GithubStatus } from '../types'
import { ghExec } from './exec'

/** The exit code the back end gives a program that isn't installed. */
const MISSING = 127

/** Is the GitHub CLI installed and logged in? */
export async function ghStatus(): Promise<GithubStatus> {
  const who = await ghExec('', ['api', 'user', '--jq', '.login'], undefined, { silent: true })
  if (who.code === MISSING) return { connected: false, login: null, reason: 'no-cli' }
  if (who.code !== 0) return { connected: false, login: null, reason: 'not-authed' }
  return { connected: true, login: who.stdout.trim() }
}

export async function ghOwners(): Promise<GithubOwners> {
  const me = await ghExec('', ['api', 'user', '--jq', '.login'], undefined, { silent: true })
  if (me.code === MISSING) throw new Error("The GitHub CLI (gh) isn't installed.")
  if (me.code !== 0) throw new Error("You aren't signed in to GitHub. Run `gh auth login`.")
  const orgsRes = await ghExec('', ['api', 'user/orgs', '--jq', '.[].login'], undefined, { silent: true })
  const orgs = orgsRes.code === 0 ? orgsRes.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : []
  return { user: me.stdout.trim(), orgs }
}

/** Create a repo via `gh repo create` and return its SSH URL for pushing. */
export async function ghCreateRepo(opts: { owner: string; name: string; description: string; isPrivate: boolean }): Promise<{ sshUrl: string }> {
  const args = ['repo', 'create', `${opts.owner}/${opts.name}`, opts.isPrivate ? '--private' : '--public']
  if (opts.description) args.push('--description', opts.description)
  const res = await ghExec('', args)
  if (res.code === MISSING) throw new Error("The GitHub CLI (gh) isn't installed. Install it and run `gh auth login`.")
  if (res.code !== 0) {
    const msg = res.stderr.trim()
    if (/already exists/i.test(msg)) throw new Error(`A repository named ${opts.name} already exists.`)
    if (/auth/i.test(msg)) throw new Error("You aren't signed in to GitHub. Run `gh auth login`.")
    throw new Error(msg || "GitHub couldn't create the repository.")
  }
  return { sshUrl: `git@github.com:${opts.owner}/${opts.name}.git` }
}

/**
 * Open a pull request for a branch via `gh pr create --fill`. Returns the
 * PR URL. If a PR already exists, returns its URL instead of erroring.
 */
export async function ghCreatePr(cwd: string, base: string, head: string): Promise<{ url: string }> {
  const res = await ghExec(cwd, ['pr', 'create', '--base', base, '--head', head, '--fill'])
  if (res.code === MISSING) throw new Error("The GitHub CLI (gh) isn't installed, and it is what opens pull requests.")
  if (res.code === 0) return { url: res.stdout.trim().split('\n').pop() ?? '' }
  const msg = res.stderr.trim()
  if (/already exists/i.test(msg)) {
    // A PR is already open for this branch — return its URL.
    const view = await ghExec(cwd, ['pr', 'view', head, '--json', 'url', '--jq', '.url'])
    return { url: view.code === 0 ? view.stdout.trim() : '' }
  }
  if (/no commits between/i.test(msg)) throw new Error("There's nothing new to review yet. Commit some work first.")
  if (/auth/i.test(msg)) throw new Error("You aren't signed in to GitHub. Run `gh auth login`.")
  throw new Error(msg || "The pull request couldn't be opened.")
}

/** Installs the GitHub CLI: winget on Windows, the package manager in a terminal elsewhere. Resolves once `gh` runs. */
export function ghInstall(): Promise<void> {
  return call('git.ghInstall')
}

/** Opens a terminal running `gh auth login`. */
export function ghAuthLogin(): Promise<void> {
  return call('git.ghLogin')
}
