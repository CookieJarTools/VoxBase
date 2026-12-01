import type { FileChangeType } from '../types'

const MARKS: Record<FileChangeType, { letter: string; tone: string; title: string }> = {
  added: { letter: 'A', tone: 'add', title: 'Added' },
  modified: { letter: 'M', tone: 'mod', title: 'Modified' },
  deleted: { letter: 'D', tone: 'del', title: 'Deleted' },
  renamed: { letter: 'R', tone: 'mod', title: 'Renamed' },
  untracked: { letter: 'U', tone: 'add', title: 'Untracked' },
  conflicted: { letter: '!', tone: 'conflict', title: 'Conflicted' }
}

/** The letter beside a changed file saying what happened to it. */
export function FileMark({ type }: { type: FileChangeType }) {
  const mark = MARKS[type]
  return (
    <span className={`git-mark ${mark.tone}`} title={mark.title}>
      {mark.letter}
    </span>
  )
}
