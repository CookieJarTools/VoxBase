import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'

describe('pictures kept with a note', () => {
  it('are drawn without a source for the page to fill in', () => {
    const html = renderMarkdown('![a cat](image:12)')
    expect(html).toContain('<img class="picture" data-image="12" alt="a cat"')
    expect(html).not.toContain('src=')
  })

  it('lie on a board when a paragraph is only pictures', () => {
    const html = renderMarkdown('![](image:1) ![](image:2)\n![](image:3)')
    expect(html).toMatch(/^<p class="board"><img[^>]*data-image="1"[^>]*><img[^>]*data-image="2"[^>]*><img[^>]*data-image="3"[^>]*><\/p>/)
  })

  it('stay in the text beside words, and alone are not a board', () => {
    expect(renderMarkdown('look ![](image:1) ![](image:2)')).not.toContain('board')
    expect(renderMarkdown('![](image:1)')).not.toContain('board')
  })

  it('leave other pictures as they were', () => {
    expect(renderMarkdown('![x](https://example.com/x.png)')).toContain('src="https://example.com/x.png"')
  })
})
