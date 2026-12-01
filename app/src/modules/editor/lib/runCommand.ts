import { installExits, installOutput, startEvents } from './events'
import { ipc } from './ipc'

// Ids are shared with the back end for as long as it runs, and a reloaded page starts counting again.
let nextId = (Date.now() % 1_000_000) * 1000 + 1

/**
 * Runs a shell command line (in `cwd` if given), calling `onLine` for each line
 * of output. Resolves with the exit code, or null if the process couldn't report one.
 * `onStart` gets the id `ipc.killCommand` takes to stop it.
 */
export async function runCommand(
  commandLine: string,
  onLine: (line: string) => void,
  cwd?: string,
  onStart?: (id: number) => void
): Promise<number | null> {
  startEvents()
  const id = nextId++
  let finish: (code: number | null) => void = () => {}
  const exited = new Promise<number | null>((resolve) => (finish = resolve))
  const stopOutput = installOutput.on(id, (payload) => onLine(payload.line))
  const stopExit = installExits.on(id, (payload) => finish(payload.code))
  try {
    await ipc.runCommand(id, commandLine, cwd)
    onStart?.(id)
    return await exited
  } finally {
    stopOutput()
    stopExit()
  }
}
