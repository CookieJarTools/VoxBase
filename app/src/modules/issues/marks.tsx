import { Icon } from '../../shell/Icon'
import type { Issue } from './api'
import type { Group } from './display'
import { PriorityIcon, StatusIcon, statusOf, statusProgress } from './meta'
import { useIssues } from './store'

/** An issue's status circle, drawn the way its project's workflow has it. */
export function IssueStatus({ issue, size }: { issue: Pick<Issue, 'projectId' | 'status' | 'statusKind'>; size?: number }) {
  const statuses = useIssues((s) => s.statuses)
  const status = statusOf(statuses, issue)
  return <StatusIcon kind={issue.statusKind} progress={status ? statusProgress(statuses, status) : undefined} color={status?.color || undefined} size={size} />
}

/** What an issue's status is called in its project. */
export function useStatusName(issue: Pick<Issue, 'projectId' | 'status'>): string {
  return useIssues((s) => statusOf(s.statuses, issue)?.name ?? issue.status.replace(/_/g, ' '))
}

/** The glyph beside a group's name. */
export function GroupMark({ mark }: { mark: Group['mark'] }) {
  switch (mark.type) {
    case 'status':
      return <StatusIcon kind={mark.kind} progress={mark.progress} color={mark.color || undefined} />
    case 'priority':
      return <PriorityIcon priority={mark.priority} />
    case 'dot':
      return <span className={`nav-dot ${mark.round ? 'nav-dot-round' : ''}`} style={{ ['--dot' as string]: mark.color }} />
    case 'icon':
      return <Icon name={mark.icon} size={14} />
  }
}

export function LabelChips({ ids }: { ids: number[] }) {
  const labels = useIssues((s) => s.labels)
  return (
    <>
      {ids.map((id) => {
        const label = labels.find((entry) => entry.id === id)
        return (
          label && (
            <span key={id} className="issue-label">
              <span className="nav-dot nav-dot-round" style={{ ['--dot' as string]: label.color }} />
              {label.name}
            </span>
          )
        )
      })}
    </>
  )
}
