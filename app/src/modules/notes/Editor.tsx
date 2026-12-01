import { autocompletion, closeBrackets, type CompletionContext } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { Decoration, EditorView, keymap, MatchDecorator, placeholder, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { useEffect, useRef } from 'react'
import { issueKeyPattern, openRef, useMentions } from '../../shell/links'
import { useNotes } from './store'

const LINK = /\[\[([^\]\[|#\n]+)(#[^\]\[|\n]*)?(\|[^\]\[\n]*)?\]\]/g

/** Marks each `[[link]]` so it can be styled and followed, and says whether its note exists. */
const linkMarks = new MatchDecorator({
  regexp: LINK,
  decoration: (match) => {
    const title = match[1].trim().toLowerCase()
    const exists = useNotes.getState().notes.some((note) => note.title.toLowerCase() === title)
    return Decoration.mark({ class: exists ? 'cm-wikilink' : 'cm-wikilink cm-wikilink-missing', attributes: { 'data-note': match[1].trim() } })
  }
})

const wikilinks = ViewPlugin.fromClass(
  class {
    marks: DecorationSet
    constructor(view: EditorView) {
      this.marks = linkMarks.createDeco(view)
    }
    update(update: ViewUpdate) {
      this.marks = linkMarks.updateDeco(update, this.marks)
    }
  },
  { decorations: (plugin) => plugin.marks }
)

/** Marks issue keys such as `VOX-12`, for the projects that exist when the note opens. */
function issueMarks() {
  const pattern = issueKeyPattern(useMentions.getState().issueKeys)
  if (!pattern) return []
  const marks = new MatchDecorator({ regexp: pattern, decoration: (match) => Decoration.mark({ class: 'cm-wikilink', attributes: { 'data-ref': `issue:${match[0]}` } }) })
  return ViewPlugin.fromClass(
    class {
      marks: DecorationSet
      constructor(view: EditorView) {
        this.marks = marks.createDeco(view)
      }
      update(update: ViewUpdate) {
        this.marks = marks.updateDeco(update, this.marks)
      }
    },
    { decorations: (plugin) => plugin.marks }
  )
}

/** After `[[`, offers the titles of the other notes. */
function completeLinks(context: CompletionContext) {
  const before = context.matchBefore(/\[\[[^\]\[|#\n]*/)
  if (!before) return null
  const current = useNotes.getState().note?.id
  return {
    from: before.from + 2,
    options: useNotes
      .getState()
      .notes.filter((note) => note.id !== current)
      .map((note) => ({ label: note.title, type: 'text', detail: note.folder || undefined, apply: `${note.title}]]` })),
    validFor: /^[^\]\[|#\n]*$/
  }
}

const theme = EditorView.theme(
  {
    '&': { color: 'var(--text)', backgroundColor: 'transparent', fontSize: 'var(--text-lg)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--font-ui)', lineHeight: '1.65', overflow: 'visible' },
    '.cm-content': { padding: '0', caretColor: 'var(--text)' },
    '.cm-line': { padding: '0' },
    '.cm-cursor': { borderLeftColor: 'var(--text)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--accent-dim)' },
    '.cm-placeholder': { color: 'var(--text-faint)' },
    '.cm-wikilink': { color: 'var(--accent-text)', cursor: 'pointer' },
    '.cm-wikilink-missing': { color: 'var(--text-dim)', textDecoration: 'underline dotted' },
    '.cm-tooltip': { border: 'none', borderRadius: 'var(--r-lg)', backgroundColor: 'var(--elevated)', boxShadow: 'var(--shadow-pop)', overflow: 'hidden' },
    '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-ui)', fontSize: 'var(--text-md)', padding: '5px', maxHeight: '240px' },
    '.cm-tooltip-autocomplete > ul > li': { padding: '5px 10px', borderRadius: 'var(--r-sm)', color: 'var(--text-dim)' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--hover)', color: 'var(--text)' },
    '.cm-completionDetail': { color: 'var(--text-faint)', fontStyle: 'normal', marginLeft: '12px' },
    '.cm-completionIcon': { display: 'none' }
  },
  { dark: true }
)

const highlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: '1.5em', fontWeight: '600', letterSpacing: '-0.01em' },
  { tag: tags.heading2, fontSize: '1.25em', fontWeight: '600' },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontSize: '1.1em', fontWeight: '600' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.link, tags.url], color: 'var(--accent-text)' },
  { tag: tags.monospace, fontFamily: 'var(--font-mono)', fontSize: '0.9em' },
  { tag: tags.quote, color: 'var(--text-dim)' },
  { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator], color: 'var(--text-faint)' },
  { tag: [tags.keyword, tags.atom], color: 'var(--info)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--ok)' },
  { tag: [tags.number, tags.bool], color: 'var(--warn)' },
  { tag: tags.comment, color: 'var(--text-faint)' }
])

/**
 * The Markdown editor for the open note. It is rebuilt when another note opens (`noteId`), and otherwise owns
 * its text: what is typed goes to the store, never the other way round.
 */
export function Editor({ noteId, initial }: { noteId: number; initial: string }) {
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!host.current) return
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initial,
        extensions: [
          history(),
          closeBrackets(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(highlight),
          autocompletion({ override: [completeLinks], icons: false }),
          wikilinks,
          issueMarks(),
          EditorView.lineWrapping,
          placeholder('Write in Markdown. Type [[ to link to another note.'),
          theme,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) useNotes.getState().setBody(update.state.doc.toString())
          }),
          EditorView.domEventHandlers({
            // Ctrl+click follows a link; a plain click places the caret, as anywhere else in the text.
            mousedown: (event) => {
              if (!(event.ctrlKey || event.metaKey)) return false
              const link = (event.target as HTMLElement).closest('.cm-wikilink')
              const title = link?.getAttribute('data-note')
              const ref = link?.getAttribute('data-ref')
              if (!title && !ref) return false
              event.preventDefault()
              if (ref) void openRef(ref)
              else if (title) void useNotes.getState().follow(title)
              return true
            }
          })
        ]
      })
    })
    // A new, empty note is ready to type into.
    if (!initial) view.focus()
    return () => view.destroy()
    // `initial` is only the starting text; later edits must not rebuild the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId])

  return <div className="note-editor" ref={host} />
}
