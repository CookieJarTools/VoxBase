/**
 * Stand-ins for the browser's `window` and `localStorage`, for unit tests that load the stores under Node.
 * Import this before anything else.
 */
const scope = globalThis as any
const storage = new Map<string, string>()

// Defined outright: Node has a `localStorage` of its own that warns when it is so much as read.
Object.defineProperty(scope, 'localStorage', {
  configurable: true,
  writable: true,
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key)
  }
})
scope.window ??= { setTimeout, clearTimeout, addEventListener: () => {}, removeEventListener: () => {} }

export const testStorage = storage
