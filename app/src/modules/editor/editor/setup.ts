import { Compartment, EditorState, type Extension } from '@codemirror/state'
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection
} from '@codemirror/view'
import {
  copyLineDown,
  copyLineUp,
  defaultKeymap,
  deleteLine,
  history,
  historyKeymap,
  indentWithTab,
  moveLineDown,
  moveLineUp,
  toggleComment
} from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from '@codemirror/language'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, startCompletion } from '@codemirror/autocomplete'
import { highlightSelectionMatches } from '@codemirror/search'
import { closeReferencePanel, formatDocument } from '@codemirror/lsp-client'
import { findBar } from './findBar'
import { dominantLineEnding, lineEnding } from './lineEnding'
import { countProblems, diagnosticsChanged } from '../lsp/diagnostics'
import { lintExtension } from '../lint/extension'
import { parameterInfo } from './signatureHelp'
import { showQuickFixes } from '../lsp/codeActions'
import { languageFor, isMarkdown, type BraceFlavor } from '../lib/languages'
import { useSettings, type Settings } from '../store/settings'
import { useStore, type CursorInfo } from '../store/store'
import { editorTheme } from './theme'
import { braceFlavor, scopeField, symbolsAt, symbolForActions } from './scopes'
import { scopeRails } from './scopeRails'
import { filePath } from './filePath'
import { actionsFor, codeLens } from './codeLens'
import { changeGutter, loadGitBase } from '../git/gutter'
import { blameExtension } from '../git/blame'
import { breakpointExtension, showBreakpoints } from '../debug/breakpoints'
import { debugHover } from '../debug/session'
import { toSymbolInfo } from './symbolInfo'
import { ide } from '../plugins/host'
import type { SymbolKind } from '../plugins/api'
import { issueLinks, openIssueAt, showIssueKeys } from './issueLinks'
import { shortcutLabel } from '../keymap/keymap'
import { useLinkPicker } from '../../../shell/links'
import { blockFolding } from './folding'
import { refreshTerminalFonts } from '../terminal/terminals'
import { stickyHeader } from './stickyHeader'
import { allViews, getView, isDirty } from './views'
import { hasLanguageServer, rename } from './actions'
import { goToDeclarationOrUsages, showUsagesOf } from './usages'
import { lspCompartment } from '../lsp/servers'
import type { MenuItem } from '../store/store'

const MARKDOWN_SYNC_MS = 120

/** CodeMirror commands that are keymap actions (see keymap/actions.ts), so their built-in keys are dropped. */
const MANAGED = new Set<unknown>([toggleComment, deleteLine, moveLineUp, moveLineDown, copyLineDown, copyLineUp, startCompletion])
const EDITING_KEYMAP = defaultKeymap.filter((b) => !MANAGED.has(b.run))

/** The right-click menu offers actions on every kind of declaration that has any. */
const ALL_KINDS: SymbolKind[] = ['namespace', 'class', 'struct', 'interface', 'enum', 'record', 'method', 'function', 'property']

const COMPLETION_KEYMAP = completionKeymap.filter((b) => !MANAGED.has(b.run))

/** Parts of each editor that follow user settings, swapped live when settings change. */
const prefsCompartment = new Compartment()
const viewPrefs = new WeakMap<EditorView, { braces: BraceFlavor; markdown: boolean }>()

function prefExtensions(settings: Settings, braces: BraceFlavor, markdown: boolean): Extension[] {
  return [
    settings.wordWrap || markdown ? EditorView.lineWrapping : [],
    settings.scopeRails && braces !== 'none' ? scopeRails : [],
    settings.codeLens ? codeLens : [],
    settings.stickyHeader && braces !== 'none' ? stickyHeader : []
  ]
}

function applyFontSize(size: number) {
  document.documentElement.style.setProperty('--ed-font-size', `${size}px`)
}

applyFontSize(useSettings.getState().editorFontSize)
useSettings.subscribe((settings, prev) => {
  if (settings.editorFontSize !== prev.editorFontSize) {
    applyFontSize(settings.editorFontSize)
    allViews().forEach((v) => v.requestMeasure())
    refreshTerminalFonts()
  }
  if (settings.wordWrap === prev.wordWrap && settings.scopeRails === prev.scopeRails && settings.codeLens === prev.codeLens && settings.stickyHeader === prev.stickyHeader) return
  for (const view of allViews()) {
    const prefs = viewPrefs.get(view)
    if (prefs) view.dispatch({ effects: prefsCompartment.reconfigure(prefExtensions(settings, prefs.braces, prefs.markdown)) })
  }
})

/** Cut, copy and paste for the right-click menu, through the system clipboard. */
async function clipboardCommand(view: EditorView, command: 'cut' | 'copy' | 'paste') {
  const { from, to } = view.state.selection.main
  try {
    if (command === 'paste') {
      const text = await navigator.clipboard.readText()
      if (text) view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true })
    } else if (from !== to) {
      await navigator.clipboard.writeText(view.state.sliceDoc(from, to))
      if (command === 'cut') view.dispatch({ changes: { from, to }, userEvent: 'delete.cut' })
    }
  } catch {
    useStore.getState().toast(`The clipboard isn't available here. Use Ctrl+${command === 'paste' ? 'V' : command === 'cut' ? 'X' : 'C'} instead.`)
  }
  view.focus()
}

function detectIndent(text: string): string {
  let tabs = 0
  let spaces = 0
  for (const line of text.split('\n', 2000)) {
    if (line.startsWith('\t')) tabs++
    else if (line.startsWith('  ')) spaces++
  }
  return tabs >= spaces && tabs > 0 ? '\t' : '    '
}

function contextMenu(view: EditorView, path: string, event: MouseEvent) {
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
  if (pos !== null && !view.state.selection.ranges.some((r) => r.from <= pos && pos <= r.to)) {
    view.dispatch({ selection: { anchor: pos } })
  }
  const lsp = hasLanguageServer(view)
  const items: MenuItem[] = [
    { label: 'Go to declaration or usages', hint: shortcutLabel('nav.definition'), onSelect: () => void goToDeclarationOrUsages(view) },
    { label: 'Find usages', hint: shortcutLabel('nav.usages'), onSelect: () => void showUsagesOf(view) },
    ...(lsp
      ? [
          { label: 'Rename symbol', onSelect: () => void rename(view) },
          { label: 'Quick fixes and refactorings', onSelect: () => void showQuickFixes(view) },
          { label: 'Reformat file', onSelect: () => void formatDocument(view) }
        ]
      : []),
    { type: 'divider' },
    { label: 'Cut', onSelect: () => void clipboardCommand(view, 'cut') },
    { label: 'Copy', onSelect: () => void clipboardCommand(view, 'copy') },
    { label: 'Paste', onSelect: () => void clipboardCommand(view, 'paste') },
    { type: 'divider' },
    { label: 'Link to…', onSelect: () => useLinkPicker.getState().open(`file:${path}`) }
  ]
  const scope = view.state.field(scopeField, false)
  const symbol = scope && symbolForActions(scope.symbols, view.state.selection.main.head)
  if (symbol) {
    const actions = actionsFor(view.state, symbol, ALL_KINDS)
    if (actions.length) {
      items.push({ type: 'divider' }, { type: 'header', label: symbol.name })
      for (const action of actions) {
        items.push({
          label: action.title ?? action.label,
          onSelect: () => void Promise.resolve(action.run(toSymbolInfo(view.state, path, symbol), ide)).catch((e) => useStore.getState().toast(e, 'error'))
        })
      }
    }
  }
  useStore.getState().openMenu(event.clientX, event.clientY, items)
}

function cursorInfo(state: EditorState): CursorInfo {
  const head = state.selection.main.head
  const line = state.doc.lineAt(head)
  const scope = state.field(scopeField, false)
  return {
    line: line.number,
    col: head - line.from + 1,
    crumbs: scope ? symbolsAt(scope.symbols, head).map((s) => ({ name: s.name, depth: s.block.depth })) : []
  }
}

// Switching tab or pane shows the new editor's position straight away.
useStore.subscribe((s, prev) => {
  if (s.active === prev.active || !s.active) return
  const view = getView(s.active)
  s.setCursor(view ? cursorInfo(view.state) : null)
})

export function createEditor(path: string, text: string, parent: HTMLElement): EditorView {
  const lang = languageFor(path)
  const languageCompartment = new Compartment()
  const markdown = isMarkdown(path)
  let mdTimer: number | undefined

  const extensions: Extension[] = [
    blameExtension,
    breakpointExtension,
    lineNumbers(),
    changeGutter,
    highlightActiveLineGutter(),
    foldGutter({ openText: '▾', closedText: '▸' }),
    blockFolding,
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    // Lines split on any ending, so every part of the editor counts lines alike even
    // in files that mix them; the file's main ending is written back on save.
    lineEnding.of(dominantLineEnding(text)),
    EditorState.tabSize.of(4),
    indentUnit.of(detectIndent(text)),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    autocompletion({ activateOnTypingDelay: 80 }),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    // Shortcuts for actions (save, find, go to definition…) come from the keymap;
    // these are only the plain editing keys it doesn't manage.
    keymap.of([
      ...closeBracketsKeymap,
      ...EDITING_KEYMAP,
      ...historyKeymap,
      ...foldKeymap,
      ...COMPLETION_KEYMAP,
      { key: 'Escape', run: closeReferencePanel },
      indentWithTab
    ]),
    findBar,
    languageCompartment.of([]),
    lspCompartment.of([]),
    braceFlavor.of(lang.braces),
    scopeField,
    filePath.of(path),
    lintExtension,
    debugHover,
    issueLinks,
    parameterInfo,
    prefsCompartment.of(prefExtensions(useSettings.getState(), lang.braces, markdown)),
    editorTheme,
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return false
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
        if (pos === null) return false
        // An issue key in a comment or a string opens its issue; anything else is a symbol to follow.
        if (openIssueAt(view, pos)) {
          event.preventDefault()
          return true
        }
        view.dispatch({ selection: { anchor: pos } })
        goToDeclarationOrUsages(view)
        event.preventDefault()
        return true
      },
      contextmenu(event, view) {
        event.preventDefault()
        contextMenu(view, path, event)
        return true
      },
      keydown(event, view) {
        view.dom.classList.toggle('cm-goto-hover', event.ctrlKey)
        return false
      },
      keyup(_event, view) {
        view.dom.classList.remove('cm-goto-hover')
        return false
      }
    }),
    EditorView.updateListener.of((update) => {
      const store = useStore.getState()
      if (diagnosticsChanged(update)) store.setProblems(path, countProblems(update.view))
      if (update.docChanged) {
        store.setDirty(path, isDirty(path, update.state.doc))
        if (markdown) {
          clearTimeout(mdTimer)
          mdTimer = window.setTimeout(
            () => useStore.getState().setMarkdownText(path, update.state.doc.toString()),
            MARKDOWN_SYNC_MS
          )
        }
      }
      // Only the focused pane's editor drives the breadcrumbs and status bar.
      if ((update.docChanged || update.selectionSet || update.focusChanged) && useStore.getState().active === path) {
        store.setCursor(cursorInfo(update.state))
      }
    })
  ]

  const view = new EditorView({ state: EditorState.create({ doc: text, extensions }), parent })
  viewPrefs.set(view, { braces: lang.braces, markdown })
  lang.load().then((support) => view.dispatch({ effects: languageCompartment.reconfigure(support) }))
  void loadGitBase(view, path)
  showBreakpoints(view)
  showIssueKeys(view)
  return view
}
