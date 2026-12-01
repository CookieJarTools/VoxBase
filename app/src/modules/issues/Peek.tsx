import { Icon } from '../../shell/Icon'
import { menuAt } from '../../shell/store'
import type { Issue } from './api'
import { Description, Properties } from './Detail'
import { issueMenu } from './List'
import { useIssues } from './store'

/** An issue shown beside the list, to read and adjust without leaving it. Space opens and closes it. */
export function Peek({ issue }: { issue: Issue }) {
  const store = useIssues.getState()
  return (
    <aside className="pane issue-peek" aria-label={`Preview of ${issue.key}`}>
      <div className="bar">
        <div className="bar-title">{issue.key}</div>
        <div className="bar-spacer" />
        <button className="btn btn-sm" title="Open the issue (Enter)" onClick={() => store.openIssue(issue.id)}>
          Open issue
        </button>
        <button className="icon-btn" title="More actions" onClick={(event) => menuAt(event, issueMenu(issue).slice(1))}>
          <Icon name="more" size={16} />
        </button>
        <button className="icon-btn" title="Close the preview (Space)" onClick={() => store.setPeek(null)}>
          <Icon name="close" size={15} />
        </button>
      </div>
      <div className="scroll">
        <div className="issue-peek-body">
          <h2 className="issue-peek-title">{issue.title}</h2>
          <Description issue={issue} />
        </div>
        <div className="issue-props">
          <Properties issue={issue} />
        </div>
      </div>
    </aside>
  )
}
