// Folds the quoted history at the end of a sender's own page (the Original view), as the Simplified view
// folds it in the text: the page is the sandboxed frame's, reached from the app's side.

/** Outlook's, Gmail's, Apple Mail's and Thunderbird's own marks for where the quoted history starts. */
const HISTORY_MARKS = '#divRplyFwdMsg, #x_divRplyFwdMsg, #appendonsend, #x_appendonsend, .gmail_quote_container, .gmail_quote, .gmail_attr, .moz-cite-prefix, .yahoo_quoted, blockquote[type="cite"]'

/** A header line of a quoted message, as text: "On … wrote:", "-----Original Message-----", or an Outlook
 *  block starting "From:" with a "Sent:" or "Date:" in it. */
function isHeaderText(text: string): boolean {
  return (
    /^On\s.{6,300}\swrote:$/i.test(text) ||
    /^-{2,}\s*Original Message\s*-{2,}$/i.test(text) ||
    (/^From:\s/i.test(text) && /\b(Sent|Date):\s/i.test(text) && text.length < 600)
  )
}

/** Where the quoted history starts in the sender's page: the earliest of the apps' own marks, Outlook's
 *  header box, and the first element holding just a header line. */
export function historyStart(page: Document): Node | null {
  const marked = page.querySelector(HISTORY_MARKS)
  const boxed = [...page.querySelectorAll<HTMLElement>('div[style], p[style]')].find((element) =>
    /border-top:\s*solid\s+#(e1e1e1|b5c4df)/i.test((element.getAttribute('style') ?? '').replace(/\s+/g, ' '))
  )
  const written = [...page.body.querySelectorAll<HTMLElement>('div, p, span, td')].find((element) =>
    isHeaderText((element.textContent ?? '').replace(/\s+/g, ' ').trim())
  )
  let start: Node | null = null
  for (const candidate of [marked, boxed, written]) {
    if (candidate && (!start || start.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_PRECEDING)) start = candidate
  }
  if (!start) return null
  // Outlook draws a rule above its header: take that with it.
  const before = (start as Element).previousElementSibling
  if (before?.tagName === 'HR') return before
  return start
}

/** Folds the quoted history at the end of the sender's page behind a button, as the Simplified view does. */
export function foldHistory(page: Document, label: { title: string; detail: string }, resized: () => void) {
  if (page.querySelector('.vx-history')) return
  const start = historyStart(page)
  const last = page.body.lastChild
  if (!start || !last) return
  const range = page.createRange()
  range.setStartBefore(start)
  range.setEndAfter(last)
  const history = page.createElement('div')
  history.className = 'vx-history'
  history.hidden = true
  history.append(range.extractContents())
  const button = page.createElement('button')
  button.className = 'vx-fold'
  button.type = 'button'
  button.setAttribute('aria-expanded', 'false')
  button.textContent = `▸ ${label.title} · ${label.detail}`
  button.addEventListener('click', () => {
    history.hidden = !history.hidden
    button.setAttribute('aria-expanded', String(!history.hidden))
    button.textContent = `${history.hidden ? '▸' : '▾'} ${label.title} · ${label.detail}`
    resized()
  })
  const style = page.createElement('style')
  style.textContent =
    '.vx-fold{display:block;margin:14px 0 6px;padding:6px 10px;border:0;border-radius:6px;background:#eef0f3;color:#4b5563;font:13px/1.4 system-ui,sans-serif;text-align:left;cursor:pointer}.vx-fold:hover{background:#e3e6ea}'
  page.head.append(style)
  page.body.append(button, history)
}
