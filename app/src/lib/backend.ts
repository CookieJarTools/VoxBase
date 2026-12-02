import { invoke } from '@tauri-apps/api/core'
import { listen as tauriListen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'

/** False when the page is open in an ordinary browser, talking to the development bridge. */
export const inTauri = '__TAURI_INTERNALS__' in window

const BRIDGE = 'http://127.0.0.1:1441'

/** Runs a back-end command such as `issues.create`. Rejects with an `Error` whose message can be shown as is. */
export async function call<T = void>(command: string, args?: object): Promise<T> {
  if (inTauri) {
    try {
      return await invoke<T>('call', { command, args: args ?? null })
    } catch (error) {
      throw new Error(messageOf(error))
    }
  }
  let reply: { ok?: T; error?: string }
  try {
    const response = await fetch(`${BRIDGE}/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command, args: args ?? null })
    })
    reply = await response.json()
  } catch {
    throw new Error("VoxBase's back end isn't running")
  }
  if (reply.error !== undefined) throw new Error(reply.error)
  return reply.ok as T
}

/** Opens a web link in the system browser. Goes through the back end, which starts the browser with the
 * user's own environment; started with an AppImage's, some browsers don't open. */
export async function openUrl(url: string): Promise<void> {
  if (inTauri) await call('editor.openExternal', { url })
  else window.open(url, '_blank', 'noreferrer')
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error) return String(error.message)
  return 'Something went wrong'
}

type Handler = (payload: never) => void
const bridgeHandlers = new Map<string, Set<Handler>>()
let polling = false

/** In a browser tab, events are fetched from the bridge in a loop that waits on the server. */
async function poll() {
  let after: number | null = null
  for (;;) {
    try {
      const response = await fetch(`${BRIDGE}/events${after === null ? '' : `?after=${after}`}`)
      const batch: { last: number; events: { event: string; payload: never }[] } = await response.json()
      after = batch.last
      for (const { event, payload } of batch.events) bridgeHandlers.get(event)?.forEach((handler) => handler(payload))
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  }
}

/** Listens for a back-end event. Returns the function that stops listening. */
export function listen<T>(event: string, handler: (payload: T) => void): () => void {
  if (inTauri) {
    let stopped = false
    let stop: (() => void) | undefined
    void tauriListen<T>(event, (message) => handler(message.payload)).then((unlisten) => {
      if (stopped) unlisten()
      else stop = unlisten
    })
    return () => {
      stopped = true
      stop?.()
    }
  }
  if (!polling) {
    polling = true
    void poll()
  }
  const handlers = bridgeHandlers.get(event) ?? new Set()
  bridgeHandlers.set(event, handlers)
  handlers.add(handler as Handler)
  return () => handlers.delete(handler as Handler)
}

export const appWindow = {
  minimize: () => void (inTauri && getCurrentWindow().minimize()),
  toggleMaximize: () => void (inTauri && getCurrentWindow().toggleMaximize()),
  close: () => void (inTauri && getCurrentWindow().close())
}
