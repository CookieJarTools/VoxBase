import { call } from '../../../lib/backend'

// The door to the back end's git runner. These keep the shapes CrumbTree's Node versions had, so the git
// logic beside this file reads the same as it did there.

export interface GitExecResult {
  stdout: string
  stderr: string
  code: number
}

export interface GitExecError extends Error {
  stderr: string
  code: number
}

export interface GitExecOptions {
  /** A probe whose failure means nothing to the user: keep it out of the operation log. */
  silent?: boolean
  env?: Record<string, string>
}

/**
 * Run `git <args>` in `cwd`. Resolves with stdout/stderr/code. Never throws for
 * non-zero exit — callers decide what a failure means (some git commands use
 * exit codes as data). Every invocation that isn't silent lands in the operation log.
 */
export function gitExec(cwd: string, args: string[], input?: string, opts?: GitExecOptions): Promise<GitExecResult> {
  return call<GitExecResult>('git.exec', { cwd, args, input, silent: opts?.silent, env: opts?.env })
}

/**
 * Run git while the back end reads its `--progress` output and sends it on as
 * `git-progress` events. Otherwise behaves like gitExec: never throws on non-zero.
 */
export function gitStream(cwd: string, args: string[], opts?: { env?: Record<string, string> }): Promise<GitExecResult> {
  return call<GitExecResult>('git.stream', { cwd, args, env: opts?.env })
}

/** The GitHub CLI. A `gh` that isn't installed answers with exit code 127. */
export function ghExec(cwd: string, args: string[], input?: string, opts?: GitExecOptions): Promise<GitExecResult> {
  return call<GitExecResult>('git.exec', { cwd, args, input, silent: opts?.silent, program: 'gh' })
}

function failure(args: string[], result: GitExecResult): GitExecError {
  const error = new Error(result.stderr.trim() || `git ${args.join(' ')} failed (exit ${result.code})`) as GitExecError
  error.stderr = result.stderr
  error.code = result.code
  return error
}

/** Run git and throw a GitExecError if it exits non-zero. Use for mutating ops. */
export async function gitOrThrow(cwd: string, args: string[], input?: string): Promise<string> {
  const result = await gitExec(cwd, args, input)
  if (result.code !== 0) throw failure(args, result)
  return result.stdout
}

/** gitStream + throw on non-zero, for mutating network ops. */
export async function gitStreamOrThrow(cwd: string, args: string[], opts?: { env?: Record<string, string> }): Promise<string> {
  const result = await gitStream(cwd, args, opts)
  if (result.code !== 0) throw failure(args, result)
  return result.stdout
}

/** Whether git is installed, and which version. Rejects with a message for the user when it isn't. */
export async function gitVersion(): Promise<string> {
  return (await call<{ version: string }>('git.available')).version
}

/** Which of these paths exist on disk. */
export function pathsExist(paths: string[]): Promise<boolean[]> {
  return call<boolean[]>('git.exists', { paths })
}

/** A file's text, or null when it can't be read. `file` is a path inside `folder`. */
export function readFileIn(folder: string, file: string): Promise<string | null> {
  return call<string | null>('git.readFile', { repo: folder, file })
}

export function writeFileIn(folder: string, file: string, content: string): Promise<void> {
  return call('git.writeFile', { repo: folder, file, content })
}

/** Joins path pieces with the separator the first one already uses. */
export function joinPath(folder: string, ...parts: string[]): string {
  const separator = folder.includes('\\') && !folder.includes('/') ? '\\' : '/'
  return [folder.replace(/[\\/]+$/, ''), ...parts].join(separator)
}

export function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || path.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(path)
}

export function baseName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

export function dirName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const at = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return at === -1 ? '' : trimmed.slice(0, at)
}
