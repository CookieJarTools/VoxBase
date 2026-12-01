export function join(...parts: string[]): string
export function tempDir(prefix: string): string
export function removeDir(dir: string): void
export function writeText(path: string, text: string): void
export function readText(path: string): string
export function git(cwd: string, ...args: string[]): string
export const backend: {
  inTauri: boolean
  call(command: string, args?: object): Promise<unknown>
  listen(event: string, handler: (payload: never) => void): () => void
  messageOf(error: unknown): string
}
