import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Icon } from './Icon'
import { issueKeyPattern, links, openRef, searchRefs, useLinkPicker, useLinks, useMentions, useMentionsOf, type LinkInfo } from './links'
import { fail } from './store'

/** A row that opens whatever a reference points at. */
export function RefRow({ info, onRemove }: { info: LinkInfo; onRemove?: () => void }) {
  return (
    <div className={`ref-row ${info.faded ? 'faded' : ''}`}>
      <button className="ref-open" onClick={() => void openRef(info.ref)}>
        <Icon name={info.icon} size={14} />
        <span className="ref-title">{info.title}</span>
        {info.hint && <span className="ref-hint">{info.hint}</span>}
      </button>
      {onRemove && (
        <button className="icon-btn" title="Remove this link" onClick={onRemove}>
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  )
}

/** Plain text in which issue keys such as `VOX-12` open the issue: a commit message, an email subject. */
export function RefText({ text }: { text: string }) {
  const keys = useMentions((s) => s.issueKeys)
  const pattern = issueKeyPattern(keys)
  if (!pattern) return <>{text}</>
  const parts: (string | { key: string })[] = []
  let from = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > from) parts.push(text.slice(from, match.index))
    parts.push({ key: match[0] })
    from = match.index + match[0].length
  }
  if (from < text.length) parts.push(text.slice(from))
  return (
    <>
      {parts.map((part, index) =>
        typeof part === 'string' ? (
          part
        ) : (
          <button
            key={index}
            className="ref-chip"
            title={`Open ${part.key}`}
            onClick={(event) => {
              event.stopPropagation()
              void openRef(`issue:${part.key}`)
            }}
          >
            {part.key}
          </button>
        )
      )}
    </>
  )
}

/** Where a piece of text, such as an issue key, is mentioned in the other modules. */
export function Mentions({ text, refresh }: { text: string; refresh?: unknown }) {
  const groups = useMentionsOf(text, refresh)
  return (
    <>
      {groups.map((group) => (
        <div key={group.label} className="linked">
          <div className="nav-heading">{group.label}</div>
          {group.results.map((info) => (
            <RefRow key={info.ref} info={info} />
          ))}
        </div>
      ))}
    </>
  )
}

/** The things linked to `of`, whichever module they live in, with a way to link more. */
export function Linked({ of }: { of: string }) {
  const found = useLinks(of)
  return (
    <div className="linked">
      <div className="nav-heading">
        Linked {found.length || ''}
        <button className="icon-btn" title="Link to an issue, note or anything else" onClick={() => useLinkPicker.getState().open(of)}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      {found.length === 0 && (
        <button className="ref-add" onClick={() => useLinkPicker.getState().open(of)}>
          <Icon name="link" size={14} />
          Link to something
        </button>
      )}
      {found.map((info) => (
        <RefRow key={info.ref} info={info} onRemove={() => void links.remove(of, info.ref).catch(fail)} />
      ))}
    </div>
  )
}

/** Searches every module for something to link to. */
export function LinkPicker() {
  const from = useLinkPicker((s) => s.from)
  const close = useLinkPicker((s) => s.close)
  const [query, setQuery] = useState('')
  const [groups, setGroups] = useState<{ label: string; results: LinkInfo[] }[]>([])
  const [searching, setSearching] = useState(false)
  const [at, setAt] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (from) setQuery('')
  }, [from])

  useEffect(() => {
    if (!from) return
    let current = true
    setSearching(true)
    // Wait for a pause in typing before asking every module.
    const timer = setTimeout(() => {
      void searchRefs(query.trim()).then((found) => {
        if (!current) return
        setGroups(found.map((group) => ({ ...group, results: group.results.filter((result) => result.ref !== from) })).filter((group) => group.results.length > 0))
        setAt(0)
        setSearching(false)
      })
    }, 120)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [from, query])

  useEffect(() => {
    listRef.current?.querySelector('.palette-item.on')?.scrollIntoView({ block: 'nearest' })
  }, [at])

  if (!from) return null
  const flat = groups.flatMap((group) => group.results)
  const pick = (info: LinkInfo | undefined) => {
    if (!info) return
    close()
    void links.add(from, info.ref).catch(fail)
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') setAt((index) => Math.min(index + 1, flat.length - 1))
    else if (event.key === 'ArrowUp') setAt((index) => Math.max(index - 1, 0))
    else if (event.key === 'Enter') pick(flat[at])
    else if (event.key === 'Escape') close()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  let index = -1
  return (
    <div className="overlay top" onMouseDown={close}>
      <div className="dialog palette" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Link to">
        <div className="palette-input">
          <Icon name="link" size={18} />
          <input autoFocus value={query} placeholder="Link to an issue, a note, a commit…" onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey} />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-list" ref={listRef}>
          {flat.length === 0 && <div className="palette-empty">{searching ? 'Searching…' : query.trim() ? `Nothing matches “${query.trim()}”` : 'Nothing to link to yet'}</div>}
          {groups.map((group) => (
            <div key={group.label}>
              <div className="palette-group">{group.label}</div>
              {group.results.map((info) => {
                index++
                const mine = index
                return (
                  <button key={info.ref} className={`palette-item ${mine === at ? 'on' : ''}`} onMouseMove={() => setAt(mine)} onClick={() => pick(info)}>
                    <Icon name={info.icon} size={15} />
                    <span className="palette-label">{info.title}</span>
                    {info.hint && <span className="hint">{info.hint}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
