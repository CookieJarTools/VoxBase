// Stands in for the back end in tests: the same `git.*` commands, run with Node. Plain JavaScript, because
// the app is type-checked without Node's types; `node.d.ts` beside this file describes it.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export { join }

export const tempDir = (prefix) => mkdtempSync(join(tmpdir(), prefix))
export const removeDir = (dir) => rmSync(dir, { recursive: true, force: true })
export const writeText = (path, text) => writeFileSync(path, text)
export const readText = (path) => readFileSync(path, 'utf8')

/** Runs git directly, for setting a test up and checking what it did. */
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })

function run({ cwd, args, input, env }) {
  return new Promise((resolve) => {
    const options = { cwd: cwd || undefined, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LANGUAGE: 'en', ...env } }
    const child = execFile('git', args, options, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
      resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '' })
    })
    if (input !== undefined) {
      child.stdin?.write(input)
      child.stdin?.end()
    }
  })
}

async function call(command, args) {
  switch (command) {
    case 'git.exec':
    case 'git.stream':
      return run(args)
    case 'git.exists':
      return args.paths.map((path) => existsSync(path))
    case 'git.readFile':
      try {
        return readFileSync(join(args.repo, args.file), 'utf8')
      } catch {
        return null
      }
    case 'git.writeFile':
      writeFileSync(join(args.repo, args.file), args.content)
      return null
    case 'git.dirState':
      return { exists: existsSync(args.path), empty: !existsSync(args.path) || readdirSync(args.path).length === 0 }
    case 'git.rebase': {
      // As the back end does: git's "editor" for the todo list copies ours over it.
      const todo = join(mkdtempSync(join(tmpdir(), 'voxbase-todo-')), 'todo.txt')
      writeFileSync(todo, args.todo)
      const result = await run({
        cwd: args.cwd,
        args: ['-c', 'core.editor=true', 'rebase', '-i', args.base ?? '--root'],
        env: { GIT_SEQUENCE_EDITOR: `cp '${todo}'` }
      })
      rmSync(join(todo, '..'), { recursive: true, force: true })
      return result
    }
    default:
      throw new Error(`the test back end has no ${command}`)
  }
}

/** What `lib/backend` exports, for `vi.mock`. */
export const backend = {
  inTauri: false,
  call,
  listen: () => () => {},
  messageOf: (error) => (error instanceof Error ? error.message : String(error))
}
