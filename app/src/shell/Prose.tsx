import { useLayoutEffect, useMemo, useRef, type MouseEvent } from 'react'
import { openUrl } from '../lib/backend'
import { renderMarkdown } from '../lib/markdown'
import { issueKeyPattern, openRef, useMentions } from './links'

/** Where a page that keeps pictures (`![](image:12)`) gets them from, and what a click on one does. */
export interface Pictures {
  /** Fills in each `img[data-image]` under `root`. */
  show(root: HTMLElement): void
  open(id: number): void
}

/**
 * Rendered Markdown. Web links open in the system browser. `[[links]]` go to `onNote`, or to the Notes module
 * when the text isn't a note itself. Issue keys such as `VOX-12` open the issue.
 */
export function Prose({ source, onNote, pictures, className = '' }: { source: string; onNote?: (title: string) => void; pictures?: Pictures; className?: string }) {
  const keys = useMentions((s) => s.issueKeys)
  const html = useMemo(() => renderMarkdown(source, { issueKeys: issueKeyPattern(keys) }), [source, keys])
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (root.current) pictures?.show(root.current)
  }, [html, pictures])
  const onClick = (event: MouseEvent) => {
    const picture = (event.target as HTMLElement).closest<HTMLElement>('img[data-image]')
    if (picture && pictures) return pictures.open(Number(picture.dataset.image))
    const link = (event.target as HTMLElement).closest('a')
    if (!link) return
    event.preventDefault()
    event.stopPropagation()
    const note = link.getAttribute('data-note')
    if (note !== null) return onNote ? onNote(note) : void openRef(`note:=${note}`)
    const ref = link.getAttribute('data-ref')
    if (ref !== null) return void openRef(ref)
    const href = link.getAttribute('href')
    if (!href || !/^(https?:|mailto:)/i.test(href)) return
    void openUrl(href)
  }
  // The HTML comes from markdown-it with raw HTML switched off, so it holds no markup the note's author wrote.
  return <div ref={root} className={`prose ${className}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
