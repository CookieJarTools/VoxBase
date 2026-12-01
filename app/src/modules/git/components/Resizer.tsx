import type { MouseEvent as ReactMouseEvent } from 'react'
import { useGit } from '../store'

interface Props {
  sizeKey: string
  axis: 'x' | 'y'
  /** Default size in px when nothing is stored. */
  def: number
  min: number
  max: number
  /** +1 if the resized panel sits *before* the handle, -1 if *after*. */
  dir?: 1 | -1
}

/** A draggable divider that adjusts a persisted layout size. Double-click resets. */
export function Resizer({ sizeKey, axis, def, min, max, dir = 1 }: Props) {
  const start = (event: ReactMouseEvent) => {
    event.preventDefault()
    const { layout, setSize } = useGit.getState()
    const startPos = axis === 'x' ? event.clientX : event.clientY
    const startSize = layout[sizeKey] ?? def
    document.body.classList.add(axis === 'x' ? 'git-resizing-x' : 'git-resizing-y')
    const onMove = (move: MouseEvent) => {
      const pos = axis === 'x' ? move.clientX : move.clientY
      setSize(sizeKey, Math.min(max, Math.max(min, startSize + dir * (pos - startPos))))
    }
    const onUp = () => {
      document.body.classList.remove('git-resizing-x', 'git-resizing-y')
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <div
      className={`git-resizer git-resizer-${axis}`}
      onMouseDown={start}
      onDoubleClick={() => useGit.getState().setSize(sizeKey, def)}
      title="Drag to resize, double-click to reset"
    />
  )
}

/** Read a persisted layout size (px). */
export function useSize(key: string, def: number): number {
  return useGit((s) => s.layout[key] ?? def)
}
