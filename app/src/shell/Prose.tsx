import { useMemo, type MouseEvent } from 'react'
import { inTauri } from '../lib/backend'
import { renderMarkdown } from '../lib/markdown'
import { issueKeyPattern, openRef, useMentions } from './links'

/**
 * Rendered Markdown. Web links open in the system browser. `[[links]]` go to `onNote`, or to the Notes module
 * when the text isn't a note itself. Issue keys such as `VOX-12` open the issue.
 */
export function Prose({ source, onNote, className = '' }: { source: string; onNote?: (title: string) => void; className?: string }) {
  const keys = useMentions((s) => s.issueKeys)
  const html = useMemo(() => renderMarkdown(source, { issueKeys: issueKeyPattern(keys) }), [source, keys])
  const onClick = (event: MouseEvent) => {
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
    if (inTauri) void import('@tauri-apps/plugin-opener').then((opener) => opener.openUrl(href))
    else window.open(href, '_blank', 'noreferrer')
  }
  // The HTML comes from markdown-it with raw HTML switched off, so it holds no markup the note's author wrote.
  return <div className={`prose ${className}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
