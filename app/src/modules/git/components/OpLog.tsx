import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { useGit } from '../store'

/** How far the git friend hauls the log up when it peeks under it. */
export const OPLOG_PEEK_HEIGHT = 96

/** Every git command the module has run, with a prompt for running one yourself. */
export function OpLog() {
  const { open, peek, toggleDrawer, opLog, runTerminal, hasRepo, height, setSize, progress } = useGit(
    useShallow((s) => ({
      open: s.drawerOpen,
      peek: s.drawerPeek,
      toggleDrawer: s.toggleDrawer,
      opLog: s.opLog,
      runTerminal: s.runTerminal,
      hasRepo: !!s.repo,
      height: s.layout.oplogH ?? 240,
      setSize: s.setSize,
      progress: s.progress
    }))
  )
  const endRef = useRef<HTMLDivElement>(null)
  const [command, setCommand] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [historyAt, setHistoryAt] = useState(-1)

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: 'nearest' })
  }, [opLog.length, open])

  if (!open) return null

  const submit = () => {
    const typed = command.trim()
    if (!typed) return
    void runTerminal(typed)
    setHistory((previous) => [...previous, typed])
    setHistoryAt(-1)
    setCommand('')
  }

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter') return submit()
    if (event.key === 'Escape') return toggleDrawer(false)
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    if (event.key === 'ArrowUp') {
      const index = historyAt === -1 ? history.length - 1 : Math.max(0, historyAt - 1)
      if (history[index] === undefined) return
      setHistoryAt(index)
      setCommand(history[index])
    } else if (historyAt !== -1) {
      const index = historyAt + 1
      setHistoryAt(index >= history.length ? -1 : index)
      setCommand(history[index] ?? '')
    }
  }

  const startResize = (event: ReactMouseEvent) => {
    event.preventDefault()
    const startY = event.clientY
    const onMove = (move: MouseEvent) => setSize('oplogH', Math.min(600, Math.max(140, height + (startY - move.clientY))))
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <div className={`git-oplog ${peek ? 'peek' : ''}`} style={{ height: peek ? OPLOG_PEEK_HEIGHT : height }}>
      <div className="git-resizer git-resizer-y" onMouseDown={startResize} title="Drag to resize" />
      <div className="git-section-head">
        <Icon name="terminal" size={14} />
        <span>Git log</span>
        <span className="git-count">{opLog.length}</span>
        <div className="bar-spacer" />
        <button className="icon-btn" onClick={() => toggleDrawer(false)} title="Close the log">
          <Icon name="close" size={14} />
        </button>
      </div>

      {progress && (
        <div className="git-progress">
          <div className="git-progress-text">
            <span>{progress.phase}</span>
            {progress.current !== null && progress.total !== null && (
              <span className="mono">
                {progress.current.toLocaleString()}/{progress.total.toLocaleString()}
              </span>
            )}
            {progress.detail && <span className="mono">{progress.detail}</span>}
            <div className="bar-spacer" />
            <span className="mono">{progress.percent}%</span>
          </div>
          <div className="progress">
            <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
          </div>
        </div>
      )}

      <div className="git-oplog-body scroll">
        {opLog.length === 0 && <div className="git-hint">Nothing has run yet.</div>}
        {opLog.map((entry) => (
          <div key={entry.id} className={`git-op ${entry.ok ? '' : 'failed'}`}>
            <span className={`git-op-mark ${entry.input ? 'typed' : entry.ok ? 'ok' : 'failed'}`}>{entry.input ? '$' : entry.ok ? '›' : '✕'}</span>
            <span className="git-op-command">{entry.command}</span>
            {!entry.input && <span className="git-op-ms">{entry.ms} ms</span>}
            {entry.stdout && <div className="git-op-out">{entry.stdout}</div>}
            {entry.stderr && <div className="git-op-out error">{entry.stderr}</div>}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <div className="git-oplog-input">
        <span className="mono">git</span>
        <input
          className="mono"
          value={command}
          aria-label="Run a git command"
          placeholder={hasRepo ? 'status · log --oneline -10 · branch -a' : 'Open a repository first'}
          disabled={!hasRepo}
          onChange={(event) => setCommand(event.target.value)}
          onKeyDown={onKey}
        />
        <button className="icon-btn" onClick={submit} disabled={!hasRepo || !command.trim()} title="Run the command">
          <Icon name="play" size={13} />
        </button>
      </div>
    </div>
  )
}
