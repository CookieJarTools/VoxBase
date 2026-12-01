import { listen } from '../../../lib/backend'

/**
 * One listener per back-end event, started when the editor first opens and never stopped, with whoever
 * cares about a process subscribing by its id. Listening only once a process has started could miss its
 * first words.
 */
function channel<T extends { id: number }>(event: string) {
  const handlers = new Map<number, Set<(payload: T) => void>>()
  /** For payloads nobody has subscribed to yet. */
  let fallback: ((payload: T) => void) | null = null
  let started = false
  return {
    start() {
      if (started) return
      started = true
      listen<T>(event, (payload) => {
        const own = handlers.get(payload.id)
        if (own?.size) own.forEach((handler) => handler(payload))
        else fallback?.(payload)
      })
    },
    on(id: number, handler: (payload: T) => void): () => void {
      const own = handlers.get(id) ?? new Set()
      handlers.set(id, own)
      own.add(handler)
      return () => {
        own.delete(handler)
        if (own.size === 0) handlers.delete(id)
      }
    },
    onUnclaimed(handler: (payload: T) => void) {
      fallback = handler
    }
  }
}

export const lspMessages = channel<{ id: number; message: string }>('editor-lsp-message')
export const lspExits = channel<{ id: number }>('editor-lsp-exit')
export const ptyOutput = channel<{ id: number; data: string }>('editor-pty-output')
export const ptyExits = channel<{ id: number; code: number | null }>('editor-pty-exit')
export const installOutput = channel<{ id: number; line: string }>('editor-install-output')
export const installExits = channel<{ id: number; code: number | null }>('editor-install-exit')

export function startEvents() {
  for (const each of [lspMessages, lspExits, ptyOutput, ptyExits, installOutput, installExits]) each.start()
}
