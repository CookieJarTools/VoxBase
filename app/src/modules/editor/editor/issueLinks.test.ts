import '../testing/globals'
import { describe, expect, it } from 'vitest'
import { issueKeyAt } from './issueLinks'

describe('issueKeyAt', () => {
  const line = '// VOX-12: see also NOTE-3, not UTF-8'

  it('finds the key under the cursor for projects that exist', () => {
    expect(issueKeyAt(line, 4, ['VOX', 'NOTE'])).toBe('VOX-12')
    expect(issueKeyAt(line, 22, ['VOX', 'NOTE'])).toBe('NOTE-3')
  })

  it('finds nothing off a key, for an unknown project, or with no projects', () => {
    expect(issueKeyAt(line, 12, ['VOX', 'NOTE'])).toBeNull()
    expect(issueKeyAt(line, 33, ['VOX', 'NOTE'])).toBeNull()
    expect(issueKeyAt(line, 4, [])).toBeNull()
  })
})
