import '../testing/globals'
import { describe, expect, it } from 'vitest'
import { parseFileArg } from './openArgs'

describe('parseFileArg', () => {
  it('reads a line and a column after a path', () => {
    expect(parseFileArg('F:\\Game\\Player.cs:42:7')).toEqual({ path: 'F:\\Game\\Player.cs', line: 42, col: 7 })
    expect(parseFileArg('src/main.rs:3')).toEqual({ path: 'src/main.rs', line: 3, col: 0 })
  })

  it('leaves a path without a position, and a drive letter, alone', () => {
    expect(parseFileArg('F:\\Game\\Player.cs')).toEqual({ path: 'F:\\Game\\Player.cs', line: 0, col: 0 })
    expect(parseFileArg('F:\\Game')).toEqual({ path: 'F:\\Game', line: 0, col: 0 })
    expect(parseFileArg('/home/me/notes.md')).toEqual({ path: '/home/me/notes.md', line: 0, col: 0 })
  })
})
