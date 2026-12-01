import { EditorView } from '@codemirror/view'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'

/** Editor chrome built from VoxBase's design tokens (theme/tokens.css), so it follows the app theme. */
const chrome = EditorView.theme(
  {
    '&': {
      color: 'var(--text)',
      backgroundColor: 'var(--bg)',
      fontSize: 'var(--ed-font-size, 12.5px)'
    },
    '.cm-scroller': {
      fontFamily: 'var(--ed-font-mono)',
      lineHeight: '1.6'
    },
    '.cm-content': {
      caretColor: 'var(--accent-hover)',
      padding: '6px 0 40vh'
    },
    // Room on the left so lanes for top-level blocks have somewhere to sit.
    '.cm-line': {
      padding: '0 8px 0 16px'
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: 'var(--accent-hover)',
      borderLeftWidth: '2px'
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection':
      {
        backgroundColor: 'var(--ed-selection) !important'
      },
    '.cm-activeLine': {
      backgroundColor: 'oklch(1 0 0 / 0.025)'
    },
    '.cm-gutters': {
      backgroundColor: 'var(--bg)',
      color: 'color-mix(in oklch, var(--text-faint) 62%, var(--bg))',
      border: 'none',
      paddingLeft: '4px'
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'transparent',
      color: 'var(--text)'
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 4px 0 8px',
      minWidth: '32px'
    },
    '.cm-foldGutter .cm-gutterElement': {
      color: 'var(--text-faint)',
      padding: '0 4px'
    },
    '.cm-foldPlaceholder': {
      backgroundColor: 'var(--hover)',
      border: 'none',
      color: 'var(--text-dim)',
      padding: '0 6px',
      borderRadius: '4px'
    },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
      backgroundColor: 'var(--accent-dim)',
      outline: '1px solid var(--accent-line)',
      borderRadius: '2px',
      color: 'inherit'
    },
    '.cm-nonmatchingBracket, &.cm-focused .cm-nonmatchingBracket': {
      backgroundColor: 'var(--danger-dim)',
      color: 'inherit'
    },
    '.cm-selectionMatch': {
      backgroundColor: 'color-mix(in oklch, var(--accent) 14%, transparent)'
    },
    '.cm-searchMatch': {
      backgroundColor: 'var(--warn-dim)',
      outline: '1px solid color-mix(in oklch, var(--warn) 40%, transparent)'
    },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'color-mix(in oklch, var(--warn) 30%, transparent)'
    },
    '.cm-tooltip': {
      backgroundColor: 'var(--elevated)',
      border: '1px solid var(--line-strong)',
      borderRadius: 'var(--r-md)',
      boxShadow: 'var(--shadow-pop)',
      color: 'var(--text-dim)',
      overflow: 'hidden'
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': {
      fontFamily: 'var(--ed-font-mono)',
      maxHeight: '18em',
      padding: '3px'
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
      padding: '2px 8px',
      borderRadius: '4px',
      lineHeight: '1.6'
    },
    '.cm-tooltip-autocomplete ul li[aria-selected]': {
      backgroundColor: 'var(--accent-dim)',
      color: 'var(--text)'
    },
    '.cm-completionDetail': {
      color: 'var(--text-faint)',
      fontStyle: 'normal',
      marginLeft: '1em'
    },
    '.cm-completionMatchedText': {
      textDecoration: 'none',
      color: 'var(--accent-hover)'
    },
    '.cm-completionIcon': {
      opacity: '0.6'
    },
    '.cm-tooltip-hover, .cm-lsp-documentation': {
      maxWidth: '640px',
      maxHeight: '320px',
      overflow: 'auto',
      lineHeight: '1.5'
    },
    '.cm-lsp-documentation pre, .cm-lsp-documentation code': {
      fontFamily: 'var(--ed-font-mono)'
    },
    '.cm-panels': {
      backgroundColor: 'var(--surface)',
      color: 'var(--text-dim)'
    },
    '.cm-panels.cm-panels-top': {
      borderBottom: '1px solid var(--line)'
    },
    '.cm-panels.cm-panels-bottom': {
      borderTop: '1px solid var(--line)'
    },
    '.cm-panel input, .cm-panel button, .cm-textfield': {
      fontFamily: 'var(--ed-font-mono)',
      fontSize: '12px'
    },
    '.cm-textfield': {
      backgroundColor: 'var(--raised)',
      border: '1px solid var(--line)',
      borderRadius: 'var(--r-sm)',
      color: 'var(--text)',
      padding: '3px 6px'
    },
    '.cm-button': {
      backgroundImage: 'none',
      backgroundColor: 'var(--raised)',
      border: '1px solid var(--line)',
      borderRadius: 'var(--r-sm)',
      color: 'var(--text-dim)'
    },
    '.cm-diagnostic-error': {
      borderLeftColor: 'var(--danger)'
    },
    '.cm-diagnostic-warning': {
      borderLeftColor: 'var(--warn)'
    },
    '.cm-lintRange-error': {
      backgroundImage: 'none',
      textDecoration: 'underline wavy var(--danger)',
      textUnderlineOffset: '3px'
    },
    '.cm-lintRange-warning': {
      backgroundImage: 'none',
      textDecoration: 'underline wavy var(--warn)',
      textUnderlineOffset: '3px'
    },
    // Notes (info and hints) stay quiet: a dotted line, not a squiggle.
    '.cm-lintRange-info, .cm-lintRange-hint': {
      backgroundImage: 'none',
      textDecoration: 'underline dotted var(--info)',
      textUnderlineOffset: '3px'
    },
    '.cm-diagnostic': {
      padding: '4px 8px 4px 10px',
      fontFamily: 'var(--ed-font-mono)',
      fontSize: '11.5px'
    },
    '.cm-diagnostic-info': {
      borderLeftColor: 'var(--info)'
    },
    '.cm-lint-rule': {
      marginLeft: '8px',
      color: 'var(--text-faint)',
      fontSize: '10.5px'
    },
    '.cm-diagnosticAction': {
      backgroundColor: 'var(--hover)',
      color: 'var(--text)',
      borderRadius: 'var(--r-sm)',
      padding: '1px 8px',
      marginLeft: '8px',
      font: 'inherit'
    },
    '.cm-diagnosticSource': {
      display: 'none'
    },
    '.cm-panel.cm-panel-lint ul': {
      maxHeight: '180px',
      fontFamily: 'var(--ed-font-mono)'
    },
    '.cm-panel.cm-panel-lint [aria-selected]': {
      backgroundColor: 'var(--accent-dim)'
    },
    '.cm-gutter-lint': {
      width: '12px'
    },
    '&.cm-goto-hover .cm-content': {
      cursor: 'pointer'
    }
  },
  { dark: true }
)

/**
 * One colour per kind of name, so code reads by shape: declarations keywords are
 * indigo and control flow purple, types teal, methods blue, members lavender,
 * locals near-white, literals warm. The colours are the `--ed-syn-*` tokens in editor.css. Covers the tags the Lezer grammars (TS,
 * Python, Rust…) emit and the ones richClike adds for the C-family modes.
 */
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.definitionKeyword, t.moduleKeyword], color: 'var(--ed-syn-keyword)' },
  { tag: [t.controlKeyword, t.operatorKeyword], color: 'var(--ed-syn-control)' },
  { tag: [t.string, t.character, t.special(t.string), t.docString], color: 'var(--ed-syn-string)' },
  { tag: [t.regexp, t.escape], color: 'var(--ed-syn-yellow)' },
  { tag: [t.number, t.integer, t.float, t.bool, t.atom, t.null, t.unit], color: 'var(--ed-syn-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--text-faint)', fontStyle: 'italic' },
  { tag: [t.typeName, t.className, t.standard(t.typeName), t.typeOperator], color: 'var(--ed-syn-type)' },
  { tag: [t.definition(t.typeName), t.definition(t.className)], color: 'var(--ed-syn-type)', fontWeight: '600' },
  { tag: t.namespace, color: 'var(--ed-syn-namespace)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--ed-syn-function)' },
  { tag: [t.function(t.definition(t.variableName)), t.definition(t.function(t.variableName))], color: 'var(--ed-syn-function)', fontWeight: '600' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--ed-syn-property)' },
  { tag: t.definition(t.propertyName), color: 'var(--ed-syn-property-def)' },
  { tag: t.variableName, color: 'var(--ed-syn-variable)' },
  { tag: t.definition(t.variableName), color: 'var(--text)' },
  { tag: [t.constant(t.variableName), t.constant(t.propertyName)], color: 'var(--ed-syn-constant)' },
  { tag: [t.standard(t.variableName), t.self], color: 'var(--ed-syn-yellow)' },
  { tag: [t.macroName, t.special(t.variableName)], color: 'var(--ed-syn-macro)' },
  { tag: t.labelName, color: 'var(--ed-syn-constant)', fontStyle: 'italic' },
  { tag: [t.meta, t.annotation, t.processingInstruction], color: 'var(--ed-syn-macro)' },
  { tag: [t.tagName], color: 'var(--ed-syn-tag)' },
  { tag: [t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.compareOperator], color: 'var(--ed-syn-operator)' },
  { tag: [t.punctuation, t.bracket, t.separator], color: 'var(--text-dim)' },
  { tag: t.heading, color: 'var(--text)', fontWeight: '700' },
  { tag: [t.heading1, t.heading2], color: 'var(--text)', fontWeight: '700' },
  { tag: t.link, color: 'var(--accent-hover)', textDecoration: 'underline' },
  { tag: t.url, color: 'var(--accent-hover)' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.monospace, color: 'var(--ed-syn-yellow)' },
  { tag: t.quote, color: 'var(--text-dim)', fontStyle: 'italic' },
  { tag: t.invalid, color: 'var(--danger)' }
])

export const editorTheme = [chrome, syntaxHighlighting(highlight)]
