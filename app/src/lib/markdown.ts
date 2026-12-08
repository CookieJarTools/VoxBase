import MarkdownIt from 'markdown-it'

/** Raw HTML in the source is shown as text, never run. */
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true })

const defaultLink = markdown.renderer.rules.link_open ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options))
markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
  // Links leave the app; `Prose` opens them in the system browser.
  tokens[index].attrSet('target', '_blank')
  tokens[index].attrSet('rel', 'noreferrer')
  return defaultLink(tokens, index, options, env, self)
}

/**
 * `![](image:12)` is a picture kept with a note. It is drawn without a source, for the page to fill in from
 * the back end, and a click on it asks to see it full size.
 */
const defaultImage = markdown.renderer.rules.image ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options))
markdown.renderer.rules.image = (tokens, index, options, env, self) => {
  const token = tokens[index]
  const kept = /^image:(\d+)$/.exec(String(token.attrGet('src') ?? ''))
  if (!kept) return defaultImage(tokens, index, options, env, self)
  const alt = markdown.utils.escapeHtml(self.renderInlineAsText(token.children ?? [], options, env))
  return `<img class="picture" data-image="${kept[1]}" alt="${alt}" title="${alt}" loading="lazy">`
}

/** A paragraph of nothing but pictures, two or more, is laid out as a board rather than a column. */
markdown.core.ruler.push('boards', (state) => {
  state.tokens.forEach((block, index) => {
    if (block.type !== 'inline' || state.tokens[index - 1]?.type !== 'paragraph_open' || !block.children) return
    const parts = block.children.filter((token) => !(token.type === 'softbreak' || token.type === 'hardbreak' || (token.type === 'text' && !token.content.trim())))
    if (parts.length < 2 || !parts.every((token) => token.type === 'image')) return
    state.tokens[index - 1].attrJoin('class', 'board')
    block.children = parts
  })
})

/** `[[Title]]`, `[[Title#heading]]` and `[[Title|shown]]` become links a click handler can follow. */
markdown.inline.ruler.before('link', 'wikilink', (state, silent) => {
  if (state.src.charCodeAt(state.pos) !== 0x5b || state.src.charCodeAt(state.pos + 1) !== 0x5b) return false
  const end = state.src.indexOf(']]', state.pos + 2)
  if (end < 0) return false
  const inner = state.src.slice(state.pos + 2, end)
  if (!inner.trim() || /[\[\]\n]/.test(inner)) return false
  if (!silent) {
    const [target, shown] = inner.split('|', 2)
    const title = target.split('#', 1)[0].trim()
    const open = state.push('wikilink_open', 'a', 1)
    open.attrSet('class', 'wikilink')
    open.attrSet('data-note', title)
    open.attrSet('href', '#')
    state.push('text', '', 0).content = (shown ?? target).trim()
    state.push('wikilink_close', 'a', -1)
  }
  state.pos = end + 2
  return true
})

/** Set per render: the pattern for issue keys that exist, so `VOX-12` links but `UTF-8` doesn't. */
let issueKeys: RegExp | null = null

/** Turns each issue key in plain text into a link to that issue. Text already inside a link is left alone. */
markdown.core.ruler.after('linkify', 'mentions', (state) => {
  if (!issueKeys) return
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue
    const out: typeof block.children = []
    let inLink = 0
    for (const token of block.children) {
      if (token.type.endsWith('link_open')) inLink++
      if (token.type.endsWith('link_close')) inLink--
      if (token.type !== 'text' || inLink > 0) {
        out.push(token)
        continue
      }
      let from = 0
      for (const match of token.content.matchAll(issueKeys)) {
        if (match.index > from) {
          const before = new state.Token('text', '', 0)
          before.content = token.content.slice(from, match.index)
          out.push(before)
        }
        const open = new state.Token('mention_open', 'a', 1)
        open.attrSet('class', 'reflink')
        open.attrSet('data-ref', `issue:${match[0]}`)
        open.attrSet('href', '#')
        const text = new state.Token('text', '', 0)
        text.content = match[0]
        out.push(open, text, new state.Token('mention_close', 'a', -1))
        from = match.index + match[0].length
      }
      if (from === 0) {
        out.push(token)
      } else if (from < token.content.length) {
        const rest = new state.Token('text', '', 0)
        rest.content = token.content.slice(from)
        out.push(rest)
      }
    }
    block.children = out
  }
})

export function renderMarkdown(source: string, mentions: { issueKeys: RegExp | null } = { issueKeys: null }): string {
  issueKeys = mentions.issueKeys
  try {
    return markdown.render(source)
  } finally {
    issueKeys = null
  }
}
