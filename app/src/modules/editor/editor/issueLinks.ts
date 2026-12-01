import { Compartment, type Extension } from '@codemirror/state'
import { Decoration, EditorView, MatchDecorator, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { issueKeyPattern, openRef, useMentions } from '../../../shell/links'
import { useStore } from '../store/store'
import { allViews } from './views'

/**
 * Issue keys such as `VOX-12`, wherever they are written in a file, are marked and open their issue on
 * Ctrl+click. Only the keys of projects that exist count, so `UTF-8` stays what it is.
 */

const mark = Decoration.mark({ class: 'cm-issue-key', attributes: { title: 'Ctrl+click to open the issue' } })

function marker(pattern: RegExp): Extension {
  const decorator = new MatchDecorator({ regexp: pattern, decoration: mark })
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = decorator.createDeco(view)
      }
      update(update: ViewUpdate) {
        this.decorations = decorator.updateDeco(update, this.decorations)
      }
    },
    { decorations: (plugin) => plugin.decorations }
  )
}

const compartment = new Compartment()

function current(): Extension {
  const pattern = issueKeyPattern(useMentions.getState().issueKeys)
  return pattern ? marker(pattern) : []
}

export const issueLinks: Extension = compartment.of([])

/** The issue key at a position in the line's text, or null. */
export function issueKeyAt(text: string, offset: number, keys: string[]): string | null {
  const pattern = issueKeyPattern(keys)
  if (!pattern) return null
  for (const match of text.matchAll(pattern)) {
    if (offset >= match.index && offset <= match.index + match[0].length) return match[0]
  }
  return null
}

/** Opens the issue whose key is at `pos`; false when there is none there. */
export function openIssueAt(view: EditorView, pos: number): boolean {
  const line = view.state.doc.lineAt(pos)
  const key = issueKeyAt(line.text, pos - line.from, useMentions.getState().issueKeys)
  if (!key) return false
  void openRef(`issue:${key}`).catch((error) => useStore.getState().toast(error, 'error'))
  return true
}

/** Gives an editor the marks for the keys known now. */
export function showIssueKeys(view: EditorView) {
  view.dispatch({ effects: compartment.reconfigure(current()) })
}

// Projects come and go as the Issues module loads; every open editor follows.
useMentions.subscribe((state, previous) => {
  if (state.issueKeys !== previous.issueKeys) allViews().forEach(showIssueKeys)
})
