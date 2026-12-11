import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { create } from 'zustand'
import { messageOf } from '../../../lib/backend'
import { ptyExits, ptyOutput, startEvents } from '../lib/events'
import { ipc } from '../lib/ipc'
import { useStore } from '../store/store'
import { usePanel } from '../store/panel'
import { samePath } from '../lib/paths'

/**
 * Terminal sessions. Each has an xterm.js screen kept alive outside React (so
 * hiding the panel or switching tabs never loses scrollback) and a
 * pseudo-terminal in Rust running a shell or a program.
 */

export interface TerminalInfo {
  id: number
  title: string
  /** Set once the shell or program has ended. */
  exitCode?: number | null
  /** Program runs (for run configurations, once they are ported) rather than an interactive shell. */
  kind: 'shell' | 'run'
  /** The project open when it started. Switching projects hides the others' terminals and leaves them running. */
  root: string | null
}

/** True when `terminal` belongs to the project `root`; one started with no folder open belongs to every project. */
export function inProject(terminal: TerminalInfo, root: string | null): boolean {
  return terminal.root === null || (root !== null && samePath(terminal.root, root))
}

/** The open project's terminals. */
export function projectTerminals(terminals: TerminalInfo[]): TerminalInfo[] {
  const root = useStore.getState().root
  return terminals.filter((t) => inProject(t, root))
}

interface Session {
  term: Terminal
  fit: FitAddon
  ptyId: number | null
  /** The last write on its way to the shell; the next one waits for it, so typing arrives in order. */
  writing: Promise<unknown>
}

function write(session: Session, data: string) {
  const ptyId = session.ptyId
  if (ptyId === null) return
  session.writing = session.writing.then(() => ipc.ptyWrite(ptyId, data)).catch(() => {})
}

interface TerminalsState {
  terminals: TerminalInfo[]
  active: number | null
}

export const useTerminals = create<TerminalsState>(() => ({ terminals: [], active: null }))

const sessions = new Map<number, Session>()
const byPty = new Map<number, number>()
/**
 * Output that arrived before we knew which terminal it belongs to. ConPTY's
 * first words are a cursor-position question the shell waits on, so it must
 * reach xterm (which answers it) rather than be dropped.
 */
const early = new Map<number, string[]>()
const exitListeners = new Map<number, (code: number | null) => void>()
let nextId = 1

function cssVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

let probe: CanvasRenderingContext2D | null | undefined

/**
 * A theme token as the `#rrggbb` xterm.js wants. The tokens are written in OKLCH, which xterm can't read,
 * so the colour is painted onto a one-pixel canvas and read back.
 */
function tokenColour(name: string, fallback: string): string {
  const value = cssVar(name, '')
  if (!value) return fallback
  probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (!probe) return fallback
  probe.fillStyle = fallback
  probe.fillStyle = value
  probe.fillRect(0, 0, 1, 1)
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
  return '#' + [r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')
}

/** The terminal's colours, from the app's tokens and the editor's own `--ed-term-*` ones (see editor.css). */
function theme() {
  return {
    background: tokenColour('--bg', '#0f1011'),
    foreground: tokenColour('--text', '#eeeff1'),
    cursor: tokenColour('--accent-hover', '#828ce0'),
    selectionBackground: tokenColour('--ed-selection', '#2c3158'),
    black: tokenColour('--active', '#1f2023'),
    red: tokenColour('--danger', '#eb5757'),
    green: tokenColour('--ok', '#4cb782'),
    yellow: tokenColour('--ed-term-yellow', '#d6b656'),
    blue: tokenColour('--info', '#4ea7fc'),
    magenta: tokenColour('--ed-term-magenta', '#b884e0'),
    cyan: tokenColour('--ed-term-cyan', '#3fb5b5'),
    white: tokenColour('--text-dim', '#9c9ea5'),
    brightBlack: tokenColour('--text-faint', '#686a71'),
    brightRed: tokenColour('--ed-term-bright-red', '#f07a7a'),
    brightGreen: tokenColour('--ed-term-bright-green', '#6fd19f'),
    brightYellow: tokenColour('--ed-term-bright-yellow', '#e8cb76'),
    brightBlue: tokenColour('--ed-term-bright-blue', '#7cbcfd'),
    brightMagenta: tokenColour('--ed-term-bright-magenta', '#cda3ea'),
    brightCyan: tokenColour('--ed-term-bright-cyan', '#66cccc'),
    brightWhite: tokenColour('--text', '#ffffff')
  }
}

let listening = false

function listenOnce() {
  if (listening) return
  listening = true
  startEvents()
  ptyOutput.onUnclaimed((payload) => {
    const id = byPty.get(payload.id)
    if (id !== undefined) sessions.get(id)?.term.write(payload.data)
    else early.set(payload.id, [...(early.get(payload.id) ?? []), payload.data])
  })
  ptyExits.onUnclaimed((payload) => {
    const id = byPty.get(payload.id)
    if (id === undefined) return
    byPty.delete(payload.id)
    const session = sessions.get(id)
    if (session) {
      session.ptyId = null
      const code = payload.code
      session.term.write(`\r\n\x1b[90m${code === 0 || code === null ? 'Process finished' : `Process exited with code ${code}`}\x1b[0m\r\n`)
    }
    useTerminals.setState((s) => ({ terminals: s.terminals.map((t) => (t.id === id ? { ...t, exitCode: payload.code } : t)) }))
    exitListeners.get(id)?.(payload.code)
    exitListeners.delete(id)
  })
}

function fontSize(): number {
  return Math.max(11, Math.round(Number.parseFloat(cssVar('--ed-font-size', '13px')) - 1))
}

export interface TerminalOptions {
  title?: string
  cwd?: string
  /** A program to run instead of the shell. */
  program?: string
  args?: string[]
  /** A command line for the shell to run (instead of an interactive shell). */
  commandLine?: string
  env?: Record<string, string>
  kind?: TerminalInfo['kind']
  /** Called when the program or shell ends. */
  onExit?: (code: number | null) => void
}

/** Opens a terminal in the bottom panel and starts its shell (or program). */
export async function openTerminal(options: TerminalOptions = {}): Promise<number> {
  listenOnce()
  const id = nextId++
  const term = new Terminal({
    fontFamily: cssVar('--ed-font-mono', 'monospace'),
    fontSize: fontSize(),
    lineHeight: 1.25,
    cursorBlink: true,
    scrollback: 10000,
    allowProposedApi: true,
    theme: theme()
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  const session: Session = { term, fit, ptyId: null, writing: Promise.resolve() }
  sessions.set(id, session)

  // Ctrl+C copies when text is selected (and interrupts otherwise); Ctrl+V pastes. Leaving the key to the
  // webview makes it send its own copy and paste events, which xterm.js handles.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey || e.altKey) return true
    const key = e.key.toLowerCase()
    if (key === 'c' && term.hasSelection()) {
      void navigator.clipboard?.writeText(term.getSelection()).catch(() => {})
      term.clearSelection()
      return false
    }
    return key !== 'v'
  })
  term.onData((data) => write(session, data))
  term.onResize(({ cols, rows }) => {
    if (session.ptyId !== null) void ipc.ptyResize(session.ptyId, cols, rows).catch(() => {})
  })
  if (options.onExit) exitListeners.set(id, options.onExit)

  const kind = options.kind ?? 'shell'
  const root = useStore.getState().root
  useTerminals.setState((s) => ({
    terminals: [...s.terminals, { id, title: options.title ?? `Terminal ${s.terminals.filter((t) => t.kind === 'shell' && inProject(t, root)).length + 1}`, kind, root }],
    active: id
  }))
  if (kind === 'shell') usePanel.getState().show('terminal')

  try {
    const ptyId = await ipc.ptySpawn({
      cwd: options.cwd ?? root ?? '.',
      program: options.program ?? null,
      args: options.args ?? [],
      commandLine: options.commandLine ?? null,
      env: options.env ?? null,
      cols: term.cols,
      rows: term.rows
    })
    session.ptyId = ptyId
    byPty.set(ptyId, id)
    for (const data of early.get(ptyId) ?? []) term.write(data)
    early.delete(ptyId)
    // The screen may have been sized while the shell was starting.
    void ipc.ptyResize(ptyId, term.cols, term.rows).catch(() => {})
  } catch (e) {
    term.write(`\x1b[31m${messageOf(e)}\x1b[0m\r\n`)
    useTerminals.setState((s) => ({ terminals: s.terminals.map((t) => (t.id === id ? { ...t, exitCode: -1 } : t)) }))
    exitListeners.get(id)?.(-1)
    exitListeners.delete(id)
  }
  return id
}

/** Puts a terminal's screen into `parent` (creating it the first time) and sizes it to fit. */
export function attachTerminal(id: number, parent: HTMLElement) {
  const session = sessions.get(id)
  if (!session) return
  if (!session.term.element) session.term.open(parent)
  else if (session.term.element.parentElement !== parent) parent.appendChild(session.term.element)
  fitTerminal(id)
}

export function fitTerminal(id: number) {
  const session = sessions.get(id)
  if (!session?.term.element?.isConnected) return
  try {
    session.fit.fit()
  } catch {
    // Not laid out yet (hidden panel); the next resize fits it.
  }
}

export function focusTerminal(id: number) {
  sessions.get(id)?.term.focus()
}

/** Stops whatever the terminal is running, keeping its output. */
export function stopTerminal(id: number) {
  const ptyId = sessions.get(id)?.ptyId
  if (ptyId != null) void ipc.ptyKill(ptyId).catch(() => {})
}

export function closeTerminal(id: number) {
  const kind = useTerminals.getState().terminals.find((t) => t.id === id)?.kind
  stopTerminal(id)
  const session = sessions.get(id)
  session?.term.dispose()
  sessions.delete(id)
  exitListeners.delete(id)
  useTerminals.setState((s) => {
    const terminals = s.terminals.filter((t) => t.id !== id)
    const active = s.active === id ? (terminals[terminals.length - 1]?.id ?? null) : s.active
    return { terminals, active }
  })
  // Closing the last shell hides the panel rather than starting a new one.
  const panel = usePanel.getState()
  if (kind === 'shell' && panel.view === 'terminal' && !projectTerminals(useTerminals.getState().terminals).some((t) => t.kind === 'shell')) panel.close()
}

/** Stops and closes the terminals a project started, for when it leaves the project list. */
export function closeProjectTerminals(root: string) {
  for (const t of useTerminals.getState().terminals) {
    if (t.root !== null && samePath(t.root, root)) closeTerminal(t.id)
  }
}

export function clearTerminal(id: number) {
  sessions.get(id)?.term.clear()
}

/** Types text into a terminal as if the user had (used to send commands to a shell). */
export function sendToTerminal(id: number, text: string) {
  const session = sessions.get(id)
  if (session) write(session, text)
}

/** Keeps terminals in step with the editor font size. */
export function refreshTerminalFonts() {
  for (const [id, session] of sessions) {
    session.term.options.fontSize = fontSize()
    fitTerminal(id)
  }
}
