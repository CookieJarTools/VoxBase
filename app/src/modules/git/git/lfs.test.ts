import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { git, join, readText, removeDir, tempDir, writeText } from '../test/node.js'
import { suggestPatterns } from '../lib/lfs-suggest'
import { listLfsRules, listRepoFiles, parseAttributes, untrackPattern, withoutRule } from './lfs'

vi.mock('../../../lib/backend', async () => (await import('../test/node.js')).backend)

const ATTRIBUTES = ['# art', '*.PSD filter=lfs diff=lfs merge=lfs -text', 'Assets/My[[:space:]]Art/** filter=lfs diff=lfs merge=lfs -text', '*.txt text eol=lf', '', '*.PSD filter=lfs diff=lfs merge=lfs -text', ''].join(
  '\n'
)

describe('parseAttributes', () => {
  it('keeps the case of a pattern, shows escaped spaces, and lists each once', () => {
    expect(parseAttributes(ATTRIBUTES)).toEqual([
      { pattern: '*.PSD', source: '.gitattributes' },
      { pattern: 'Assets/My Art/**', source: '.gitattributes' }
    ])
    expect(parseAttributes('')).toEqual([])
  })
})

describe('withoutRule', () => {
  it('removes a rule whatever its case, and leaves the other lines', () => {
    const next = withoutRule(ATTRIBUTES, '*.psd')
    expect(next).not.toMatch(/PSD/)
    expect(next).toContain('*.txt text eol=lf')
    expect(next).toContain('Assets/My[[:space:]]Art/**')
    expect(withoutRule(ATTRIBUTES, 'assets/my art/**')).not.toContain('Assets/')
  })

  it('says when there is no such rule, and empties a file that held nothing else', () => {
    expect(withoutRule(ATTRIBUTES, '*.png')).toBeNull()
    // A line that isn't an LFS rule is never removed, whatever its pattern.
    expect(withoutRule(ATTRIBUTES, '*.txt')).toBeNull()
    expect(withoutRule('*.bin filter=lfs diff=lfs merge=lfs -text\n', '*.bin')).toBe('')
  })
})

describe('rules in a repository', () => {
  let repo = ''
  beforeEach(() => {
    repo = tempDir('voxbase-lfs-')
    git(repo, 'init', '-q', '-b', 'main')
  })
  afterEach(() => removeDir(repo))

  it('reads the rules from .gitattributes and rewrites the file to untrack', async () => {
    writeText(join(repo, '.gitattributes'), ATTRIBUTES)
    expect((await listLfsRules(repo)).map((rule) => rule.pattern)).toEqual(['*.PSD', 'Assets/My Art/**'])
    await untrackPattern(repo, '*.psd')
    expect((await listLfsRules(repo)).map((rule) => rule.pattern)).toEqual(['Assets/My Art/**'])
    expect(readText(join(repo, '.gitattributes'))).toContain('*.txt text eol=lf')
  })

  it('offers tracked and new files for a rule, but not ignored ones', async () => {
    writeText(join(repo, '.gitignore'), 'build/\n')
    writeText(join(repo, 'tracked.psd'), 'x')
    git(repo, 'add', 'tracked.psd')
    writeText(join(repo, 'new file.wav'), 'x')
    git(repo, 'init', '-q', 'build')
    expect(await listRepoFiles(repo)).toEqual(['.gitignore', 'new file.wav', 'tracked.psd'])
  })
})

describe('suggestPatterns', () => {
  it('goes from the file itself to everything like it', () => {
    expect(suggestPatterns('Assets/Art/hero.psd').map((suggestion) => suggestion.pattern)).toEqual(['Assets/Art/hero.psd', '*.psd', '**/hero.psd', 'Assets/Art/**', 'Assets/Art/*.psd'])
  })

  it('has less to offer for a file at the top, or one without an extension', () => {
    expect(suggestPatterns('./movie.mp4').map((suggestion) => suggestion.pattern)).toEqual(['movie.mp4', '*.mp4', '**/movie.mp4'])
    expect(suggestPatterns('bin/tool').map((suggestion) => suggestion.pattern)).toEqual(['bin/tool', '**/tool', 'bin/**'])
    expect(suggestPatterns('.gitignore').map((suggestion) => suggestion.pattern)).toEqual(['.gitignore', '**/.gitignore'])
    expect(suggestPatterns('Assets/Big/', true).map((suggestion) => suggestion.pattern)).toEqual(['Assets/Big/**'])
  })
})
