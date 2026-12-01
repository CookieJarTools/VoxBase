import { useEffect, useRef } from 'react'
import { useNotes } from './store'

interface Node {
  id: number | null
  title: string
  x: number
  y: number
  vx: number
  vy: number
  degree: number
}

/** Every note as a dot, joined to the notes it links to. Drag to move around, scroll to zoom, click to open. */
export function Graph() {
  const notes = useNotes((s) => s.notes)
  const current = useNotes((s) => s.note?.id ?? null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    // Notes, plus a ghost for each title that is linked to but not written yet.
    const byTitle = new Map<string, Node>()
    const spread = 60 * Math.sqrt(notes.length + 1)
    const place = (id: number | null, title: string): Node => {
      const angle = byTitle.size * 2.4
      const radius = spread * Math.sqrt((byTitle.size + 1) / (notes.length + 1))
      const node = { id, title, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, vx: 0, vy: 0, degree: 0 }
      byTitle.set(title.toLowerCase(), node)
      return node
    }
    for (const note of notes) place(note.id, note.title)
    const edges: [Node, Node][] = []
    for (const note of notes) {
      const from = byTitle.get(note.title.toLowerCase())!
      for (const link of note.links) {
        const to = byTitle.get(link.toLowerCase()) ?? place(null, link)
        if (to === from) continue
        edges.push([from, to])
        from.degree++
        to.degree++
      }
    }
    const nodes = [...byTitle.values()]

    const style = getComputedStyle(canvas)
    const colour = (name: string) => style.getPropertyValue(name).trim()
    const colours = { line: colour('--line-strong'), node: colour('--text-dim'), ghost: colour('--text-faint'), accent: colour('--accent'), text: colour('--text-dim'), bright: colour('--text') }
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    let scale = 1
    let offsetX = 0
    let offsetY = 0
    let hovered: Node | null = null
    let heat = 1
    let frame = 0

    const step = () => {
      // Dots push each other apart, links pull their ends together, and everything drifts to the middle.
      for (const a of nodes) {
        for (const b of nodes) {
          if (a === b) continue
          const dx = a.x - b.x
          const dy = a.y - b.y
          const distance = Math.max(dx * dx + dy * dy, 25)
          const push = 5200 / distance
          a.vx += (dx / Math.sqrt(distance)) * push
          a.vy += (dy / Math.sqrt(distance)) * push
        }
        a.vx -= a.x * 0.006
        a.vy -= a.y * 0.006
      }
      for (const [a, b] of edges) {
        const dx = b.x - a.x
        const dy = b.y - a.y
        const distance = Math.sqrt(dx * dx + dy * dy) || 1
        const pull = (distance - 150) * 0.012
        a.vx += (dx / distance) * pull
        a.vy += (dy / distance) * pull
        b.vx -= (dx / distance) * pull
        b.vy -= (dy / distance) * pull
      }
      for (const node of nodes) {
        node.vx *= 0.82
        node.vy *= 0.82
        node.x += node.vx * heat
        node.y += node.vy * heat
      }
      heat *= 0.985
    }

    const draw = () => {
      const ratio = window.devicePixelRatio || 1
      const { width, height } = canvas.getBoundingClientRect()
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio)
        canvas.height = Math.round(height * ratio)
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, width, height)
      context.translate(width / 2 + offsetX, height / 2 + offsetY)
      context.scale(scale, scale)

      const near = new Set<Node>()
      if (hovered) {
        near.add(hovered)
        for (const [a, b] of edges) {
          if (a === hovered) near.add(b)
          if (b === hovered) near.add(a)
        }
      }
      context.lineWidth = 1 / scale
      for (const [a, b] of edges) {
        const lit = hovered && (a === hovered || b === hovered)
        context.strokeStyle = lit ? colours.accent : colours.line
        context.globalAlpha = hovered && !lit ? 0.25 : 1
        context.beginPath()
        context.moveTo(a.x, a.y)
        context.lineTo(b.x, b.y)
        context.stroke()
      }
      context.font = `${11 / scale}px Inter Variable, sans-serif`
      context.textAlign = 'center'
      for (const node of nodes) {
        const radius = 3.5 + Math.min(node.degree, 8) * 0.7
        const lit = !hovered || near.has(node)
        context.globalAlpha = lit ? 1 : 0.25
        context.fillStyle = node.id === current || node === hovered ? colours.accent : node.id === null ? colours.ghost : colours.node
        context.beginPath()
        context.arc(node.x, node.y, radius, 0, Math.PI * 2)
        context.fill()
        // Names crowd the picture when zoomed out, so only the ones in play show then.
        if (scale > 0.7 || near.has(node) || node.id === current) {
          context.fillStyle = node === hovered || node.id === current ? colours.bright : colours.text
          context.fillText(node.title, node.x, node.y + radius + 13 / scale)
        }
      }
      context.globalAlpha = 1
    }

    const tick = () => {
      if (heat > 0.02) step()
      draw()
      frame = requestAnimationFrame(tick)
    }
    if (still) {
      // Without motion, settle the layout first and show only the result.
      for (let index = 0; index < 300; index++) step()
      heat = 0
    }
    frame = requestAnimationFrame(tick)

    const at = (event: MouseEvent): Node | null => {
      const rect = canvas.getBoundingClientRect()
      const x = (event.clientX - rect.left - rect.width / 2 - offsetX) / scale
      const y = (event.clientY - rect.top - rect.height / 2 - offsetY) / scale
      let best: Node | null = null
      let bestDistance = (14 / scale) ** 2
      for (const node of nodes) {
        const distance = (node.x - x) ** 2 + (node.y - y) ** 2
        if (distance < bestDistance) {
          best = node
          bestDistance = distance
        }
      }
      return best
    }

    let drag: { x: number; y: number; moved: boolean } | null = null
    const onDown = (event: MouseEvent) => {
      drag = { x: event.clientX, y: event.clientY, moved: false }
    }
    const onMove = (event: MouseEvent) => {
      if (drag) {
        const dx = event.clientX - drag.x
        const dy = event.clientY - drag.y
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true
        offsetX += dx
        offsetY += dy
        drag.x = event.clientX
        drag.y = event.clientY
        return
      }
      hovered = at(event)
      canvas.style.cursor = hovered ? 'pointer' : 'grab'
    }
    const onUp = (event: MouseEvent) => {
      const clicked = drag && !drag.moved ? at(event) : null
      drag = null
      if (!clicked) return
      if (clicked.id !== null) void useNotes.getState().open(clicked.id)
      else void useNotes.getState().follow(clicked.title)
    }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      scale = Math.max(0.25, Math.min(3, scale * (event.deltaY < 0 ? 1.1 : 0.9)))
    }
    const onLeave = () => {
      hovered = null
      drag = null
    }
    canvas.addEventListener('mousedown', onDown)
    canvas.addEventListener('mousemove', onMove)
    canvas.addEventListener('mouseup', onUp)
    canvas.addEventListener('mouseleave', onLeave)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      cancelAnimationFrame(frame)
      canvas.removeEventListener('mousedown', onDown)
      canvas.removeEventListener('mousemove', onMove)
      canvas.removeEventListener('mouseup', onUp)
      canvas.removeEventListener('mouseleave', onLeave)
      canvas.removeEventListener('wheel', onWheel)
    }
  }, [notes, current])

  return <canvas className="note-graph" ref={canvasRef} aria-label="Graph of notes and the links between them" />
}
