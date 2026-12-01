import { call } from '../../../lib/backend'

export interface DirEntry {
  name: string
  path: string
  isDir: boolean
}

export interface TypeLocation {
  name: string
  path: string
  line: number
}

export interface SearchOptions {
  root: string
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
  fileMask: string
  includeHidden: boolean
  maxResults: number
}

export interface SearchMatch {
  path: string
  /** 1-based. */
  line: number
  /** UTF-16 column of the match within the line. */
  col: number
  len: number
  text: string
}

export interface SearchResult {
  matches: SearchMatch[]
  filesWithMatches: number
  truncated: boolean
}

export interface IndexedSymbol {
  name: string
  kind: 'type' | 'function'
  detail: string
  path: string
  line: number
}

/** What a terminal runs; see `Launch` in src-tauri/src/editor/pty.rs. */
export interface PtyLaunch {
  cwd: string
  program: string | null
  args: string[]
  commandLine: string | null
  env: Record<string, string> | null
  cols: number
  rows: number
}

/** What VoxBase was asked to open on the command line; line and col are 1-based, 0 when not given. */
export interface OpenArgs {
  folder: string | null
  files: { path: string; line: number; col: number }[]
}

export interface GitOutput {
  code: number
  stdout: string
  stderr: string
}

/** Typed wrappers over the commands in src-tauri/src/editor. */
export const ipc = {
  listDir: (path: string) => call<DirEntry[]>('editor.listDir', { path }),
  readText: (path: string) => call<string>('editor.readText', { path }),
  writeText: (path: string, content: string) => call('editor.writeText', { path, content }),
  createFile: (path: string) => call('editor.createFile', { path }),
  createDir: (path: string) => call('editor.createDir', { path }),
  rename: (from: string, to: string) => call('editor.rename', { from, to }),
  remove: (path: string) => call('editor.remove', { path }),
  pathState: (path: string) => call<'missing' | 'empty' | 'used'>('editor.pathState', { path }),
  listFiles: (root: string) => call<string[]>('editor.listFiles', { root }),
  findTypeDefinitions: (root: string, names: string[], extensions: string[]) =>
    call<TypeLocation[]>('editor.findTypeDefinitions', { root, names, extensions }),

  searchProject: (options: SearchOptions) => call<SearchResult>('editor.searchProject', { options }),
  indexSymbols: (root: string) => call<IndexedSymbol[]>('editor.indexSymbols', { root }),

  lspStart: (command: string, args: string[], root: string) => call<number>('editor.lspStart', { command, args, root }),
  lspSend: (id: number, message: string) => call('editor.lspSend', { id, message }),
  lspStop: (id: number) => call('editor.lspStop', { id }),

  ptySpawn: (launch: PtyLaunch) => call<number>('editor.ptySpawn', launch),
  ptyWrite: (id: number, data: string) => call('editor.ptyWrite', { id, data }),
  ptyResize: (id: number, cols: number, rows: number) => call('editor.ptyResize', { id, cols, rows }),
  ptyKill: (id: number) => call('editor.ptyKill', { id }),

  which: (program: string) => call<string | null>('editor.which', { program }),
  refreshPath: () => call('editor.refreshPath'),
  openExternal: (url: string) => call('editor.openExternal', { url }),
  openPath: (path: string) => call('editor.openPath', { path }),
  runCommand: (id: number, commandLine: string, cwd?: string) => call('editor.runCommand', { id, commandLine, cwd: cwd ?? null }),
  killCommand: (id: number) => call('editor.killCommand', { id }),
  appendLog: (line: string) => call('editor.appendLog', { line }),
  openInTerminal: (cwd: string, args: string[]) => call('editor.openInTerminal', { cwd, args }),
  writeTemp: (name: string, content: string) => call<string>('editor.writeTemp', { name, content }),
  /** `~/.whisk/plugins`, shared with Whisk. */
  pluginsDir: () => call<string>('editor.pluginsDir'),
  /** `~/.whisk/debuggers`, shared with Whisk. */
  debuggersDir: () => call<string>('editor.debuggersDir'),
  bundledPath: (name: string) => call<string>('editor.bundledPath', { name }),
  copyDir: (from: string, to: string) => call('editor.copyDir', { from, to }),
  removeFile: (path: string) => call('editor.removeFile', { path }),
  startupArgs: () => call<OpenArgs>('editor.startupArgs'),

  /** Runs git through the Git module's back end; probes stay out of its operation log. */
  git: (cwd: string, args: string[], stdin?: string) => call<GitOutput>('git.exec', { cwd, args, input: stdin, silent: true })
}
