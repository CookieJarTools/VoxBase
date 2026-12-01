import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { ago } from '../../lib/format'
import { Icon } from '../../shell/Icon'
import { Prose } from '../../shell/Prose'
import { confirm, menuAt, prompt, type MenuEntry } from '../../shell/store'
import type { Health, Issue, Milestone, Project, ProjectPatch, ProjectState, ProjectUpdate, StatusDef } from './api'
import { progress } from './display'
import { COLOURS, daysBetween, HEALTH, kindLabel, KINDS, PROJECT_STATES, shortDate, StatusIcon, statusesOf, statusProgress, today } from './meta'
import { useIssues } from './store'
import './project.css'

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
const act = () => useIssues.getState()

/** A project's overview: what it is, how far along it is, and how its workflow is set up. */
export function ProjectPage({ project }: { project: Project }) {
  const all = useIssues((state) => state.issues)
  const issues = useMemo(() => all.filter((issue) => issue.projectId === project.id && issue.archived === null), [all, project.id])
  return (
    <div className="scroll project-page">
      {/* Keyed, so drafts typed for one project don't follow to the next. */}
      <div className="project-column" key={project.id}>
        <Header project={project} />
        <Description project={project} />
        <Progress project={project} issues={issues} />
        <Milestones project={project} issues={issues} />
        <Updates project={project} />
        <Workflow project={project} issues={issues} />
        <Automation project={project} />
      </div>
    </div>
  )
}

function Section({ title, tools, children }: { title: string; tools?: ReactNode; children: ReactNode }) {
  return (
    <section className="project-section">
      <div className="project-section-head">
        <h2>{title}</h2>
        {tools}
      </div>
      {children}
    </section>
  )
}

/** A date that is saved as soon as it is whole. Emptying it clears the date. */
function DateField({ label, value, onCommit }: { label: string; value: string | null; onCommit(value: string | null): void }) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => setText(value ?? ''), [value])
  const change = (next: string) => {
    setText(next)
    // A year arrives one digit at a time (0002, 0020, …), so wait for a real one.
    if ((next === '' || next >= '1900') && next !== (value ?? '')) onCommit(next || null)
  }
  return (
    <label className="field project-prop">
      <span className="label">{label}</span>
      <input type="date" className="input" value={text} onChange={(event) => change(event.target.value)} onBlur={() => setText(value ?? '')} />
    </label>
  )
}

function Header({ project }: { project: Project }) {
  const patch = (change: ProjectPatch) => void act().patchProject(project.id, change)
  return (
    <header className="project-header">
      <div className="project-title">
        <span className="project-dot" style={{ background: project.color }} />
        <h1>{project.name}</h1>
        <span className="project-key">{project.key}</span>
      </div>
      <div className="project-props">
        <label className="field project-prop">
          <span className="label">State</span>
          <select className="input" value={project.state} onChange={(event) => patch({ state: event.target.value as ProjectState })}>
            {PROJECT_STATES.map((state) => (
              <option key={state.id} value={state.id}>
                {state.label}
              </option>
            ))}
          </select>
        </label>
        <DateField label="Start date" value={project.starts} onCommit={(starts) => patch({ starts })} />
        <DateField label="Target date" value={project.target} onCommit={(target) => patch({ target })} />
        <button className="btn btn-sm project-edit" onClick={() => act().setProjectDialog({ project })}>
          <Icon name="edit" size={14} />
          Edit name and colour
        </button>
      </div>
    </header>
  )
}

function Description({ project }: { project: Project }) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  const edit = () => {
    cancelled.current = false
    setDraft(project.description)
  }
  /** Runs when the field loses focus, which is also how Ctrl+Enter and Escape leave it. */
  const leave = () => {
    const text = draft?.trim()
    setDraft(null)
    if (!cancelled.current && text !== undefined && text !== project.description) void act().patchProject(project.id, { description: text })
  }
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') cancelled.current = true
    if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.blur()
    }
  }
  // Selecting text to copy it shouldn't start an edit.
  const onProse = () => !window.getSelection()?.toString() && edit()
  return (
    <Section
      title="Description"
      tools={
        draft === null &&
        project.description && (
          <button className="icon-btn" title="Edit description" aria-label="Edit description" onClick={edit}>
            <Icon name="edit" size={14} />
          </button>
        )
      }
    >
      {draft !== null ? (
        <>
          <textarea
            className="input project-description-edit"
            aria-label="Description"
            placeholder="Add a description…"
            autoFocus
            rows={Math.min(24, Math.max(5, draft.split('\n').length + 1))}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={leave}
            onKeyDown={onKey}
          />
          <p className="hint">Markdown. Ctrl+Enter saves, Escape cancels.</p>
        </>
      ) : project.description ? (
        <div className="project-description" onClick={onProse}>
          <Prose source={project.description} />
        </div>
      ) : (
        <button className="project-description project-placeholder" onClick={edit}>
          Add a description…
        </button>
      )}
    </Section>
  )
}

/** Completed, started and remaining work as one bar. */
function Bar({ done, started, total }: { done: number; started: number; total: number }) {
  const share = (count: number) => `${total ? (count / total) * 100 : 0}%`
  return (
    <div className="project-bar" role="img" aria-label={`${done} of ${total} completed, ${started} started`}>
      <span className="project-bar-done" style={{ width: share(done) }} />
      <span className="project-bar-started" style={{ width: share(started) }} />
    </div>
  )
}

const percentOf = (done: number, total: number) => (total ? Math.round((done / total) * 100) : 0)

function Progress({ project, issues }: { project: Project; issues: Issue[] }) {
  const { total, started, done, points, pointsDone } = progress(issues)
  const days = project.target ? daysBetween(today(), project.target) : null
  return (
    <Section title="Progress">
      {total === 0 ? (
        <p className="hint">No issues to count yet.</p>
      ) : (
        <>
          <Bar done={done} started={started} total={total} />
          <div className="project-legend">
            <span className="project-legend-done">{done} completed</span>
            <span className="project-legend-started">{started} started</span>
            <span className="project-legend-rest">{total - done - started} remaining</span>
            <span className="project-legend-total">
              {percentOf(done, total)}%{issues.some((issue) => issue.estimate !== null) && ` · ${pointsDone} of ${plural(points, 'point')} done`}
            </span>
          </div>
        </>
      )}
      {days !== null && (
        <p className={`project-target ${days < 0 ? 'late' : ''}`}>
          <Icon name="calendar" size={14} />
          {days > 0 ? `${plural(days, 'day')} to target` : days === 0 ? 'Target is today' : `Target passed ${plural(-days, 'day')} ago`}
        </p>
      )}
    </Section>
  )
}

function Milestones({ project, issues }: { project: Project; issues: Issue[] }) {
  const all = useIssues((state) => state.milestones)
  const own = useMemo(() => all.filter((milestone) => milestone.projectId === project.id).sort((a, b) => a.position - b.position), [all, project.id])
  const [name, setName] = useState('')
  const [target, setTarget] = useState<string | null>(null)
  const add = (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim()) return
    void act().saveMilestone({ projectId: project.id, name: name.trim(), target })
    setName('')
    setTarget(null)
  }
  return (
    <Section title="Milestones">
      {own.length === 0 && <p className="hint">Milestones split a project into stages, each with its own date.</p>}
      {own.map((milestone) => (
        <MilestoneRow key={milestone.id} milestone={milestone} issues={issues} />
      ))}
      <form className="project-add" onSubmit={add}>
        <label className="field project-add-name">
          <span className="label">New milestone</span>
          <input className="input" value={name} placeholder="Beta" onChange={(event) => setName(event.target.value)} />
        </label>
        <DateField label="Target date (optional)" value={target} onCommit={setTarget} />
        <button className="btn" type="submit" disabled={!name.trim()}>
          Add milestone
        </button>
      </form>
    </Section>
  )
}

function MilestoneRow({ milestone, issues }: { milestone: Milestone; issues: Issue[] }) {
  const [dating, setDating] = useState(false)
  const own = issues.filter((issue) => issue.milestoneId === milestone.id)
  const { total, started, done } = progress(own)
  const save = (change: Partial<Pick<Milestone, 'name' | 'target'>>) => void act().saveMilestone({ id: milestone.id, projectId: milestone.projectId, name: milestone.name, target: milestone.target, ...change })
  const show = () => {
    const state = act()
    state.setTab('issues')
    // Toggling a milestone that is already filtered on would take it away again.
    if (!state.conditions.some((condition) => condition.field === 'milestone' && condition.values.includes(milestone.id))) state.toggleCondition('milestone', milestone.id)
  }
  const rename = async () => {
    const name = (await prompt({ title: 'Rename milestone', label: 'Name', confirm: 'Rename', value: milestone.name }))?.trim()
    if (name && name !== milestone.name) save({ name })
  }
  const remove = async () => {
    const message = own.length ? `${plural(own.length, 'issue is', 'issues are')} kept and no longer belong to a milestone.` : 'It has no issues.'
    if (await confirm({ title: `Delete the milestone ${milestone.name}?`, message, confirm: 'Delete milestone', danger: true })) void act().deleteMilestone(milestone.id)
  }
  const endDate = (input: HTMLInputElement, keep: boolean) => {
    setDating(false)
    const next = input.value || null
    if (keep && next !== milestone.target && (next === null || next >= '1900')) save({ target: next })
  }
  return (
    <div className="project-row project-milestone">
      <Icon name="flag" size={14} className="project-row-icon" />
      <button className="project-row-name project-link" title="Show this milestone's issues" onClick={show}>
        {milestone.name}
      </button>
      {dating ? (
        <input
          type="date"
          className="input project-row-date"
          aria-label={`Target date of ${milestone.name}`}
          autoFocus
          defaultValue={milestone.target ?? ''}
          onBlur={(event) => endDate(event.currentTarget, true)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return
            event.stopPropagation()
            endDate(event.currentTarget, event.key === 'Enter')
          }}
        />
      ) : (
        <span className="project-row-meta">{milestone.target ? shortDate(milestone.target) : 'No date'}</span>
      )}
      <span className="project-milestone-progress">
        <Bar done={done} started={started} total={total} />
        <span className="project-row-meta">{total ? `${percentOf(done, total)}% of ${total}` : 'No issues'}</span>
      </span>
      <span className="project-row-actions">
        <IconButton icon="edit" label="Rename" onClick={rename} />
        <IconButton icon="calendar" label="Change date" onClick={() => setDating(true)} />
        <IconButton icon="trash" label="Delete" onClick={remove} />
      </span>
    </div>
  )
}

function IconButton({ icon, label, title = label, disabled, onClick }: { icon: 'edit' | 'calendar' | 'trash' | 'arrowUp' | 'arrowDown'; label: string; title?: string; disabled?: boolean; onClick(event: MouseEvent): void }) {
  return (
    <button className="icon-btn" title={title} aria-label={label} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={14} />
    </button>
  )
}

function Updates({ project }: { project: Project }) {
  const all = useIssues((state) => state.updates)
  const own = useMemo(() => all.filter((update) => update.projectId === project.id).sort((a, b) => b.created - a.created), [all, project.id])
  const [health, setHealth] = useState<Health>(own[0]?.health ?? 'on_track')
  const [body, setBody] = useState('')
  const post = () => {
    if (!body.trim()) return
    void act().addUpdate(project.id, health, body.trim())
    setBody('')
  }
  return (
    <Section title="Updates">
      <div className="project-composer">
        <div className="field">
          <span className="label" id="project-health-label">
            Health
          </span>
          <div className="segmented project-health" role="group" aria-labelledby="project-health-label">
            {HEALTH.map((entry) => (
              <button key={entry.id} type="button" className={`project-health-${entry.id} ${health === entry.id ? 'on' : ''}`} aria-pressed={health === entry.id} onClick={() => setHealth(entry.id)}>
                <span className="dot" />
                {entry.label}
              </button>
            ))}
          </div>
        </div>
        <label className="field">
          <span className="label">Update</span>
          <textarea
            className="input"
            value={body}
            placeholder="What changed since the last update?"
            onChange={(event) => setBody(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && (event.ctrlKey || event.metaKey) && post()}
          />
        </label>
        <button className="btn btn-primary project-post" disabled={!body.trim()} onClick={post}>
          Post update
        </button>
      </div>
      {own.map((update) => (
        <UpdateItem key={update.id} update={update} />
      ))}
    </Section>
  )
}

function UpdateItem({ update }: { update: ProjectUpdate }) {
  const remove = async () => {
    if (await confirm({ title: 'Delete this update?', message: 'It is removed from the project for good.', confirm: 'Delete update', danger: true })) void act().deleteUpdate(update.id)
  }
  return (
    <article className="project-update">
      <div className="project-update-head">
        <span className={`project-health-tag project-health-${update.health}`}>
          <span className="dot" />
          {HEALTH.find((entry) => entry.id === update.health)?.label ?? update.health}
        </span>
        <span className="project-row-meta" title={new Date(update.created).toLocaleString()}>
          {ago(update.created)}
        </span>
        <IconButton icon="trash" label="Delete update" onClick={remove} />
      </div>
      <Prose source={update.body} />
    </article>
  )
}

function Workflow({ project, issues }: { project: Project; issues: Issue[] }) {
  const all = useIssues((state) => state.statuses)
  const own = useMemo(() => statusesOf(all, project.id), [all, project.id])
  const add = async (kind: (typeof KINDS)[number]) => {
    const name = (await prompt({ title: `Add a ${kind.label.toLowerCase()} status`, label: 'Name', confirm: 'Add status' }))?.trim()
    if (name) void act().createStatus(project.id, name, kind.id)
  }
  return (
    <Section title="Workflow">
      <p className="hint">A status's kind decides whether its issues count as open or closed: completed and cancelled close them.</p>
      {KINDS.map((kind) => {
        const siblings = own.filter((status) => status.kind === kind.id)
        return (
          <div className="project-kind" key={kind.id}>
            <div className="project-kind-head">
              <h3>{kind.label}</h3>
              <button className="btn btn-ghost btn-sm" aria-label={`Add ${kind.label.toLowerCase()} status`} onClick={() => add(kind)}>
                <Icon name="plus" size={14} />
                Add status
              </button>
            </div>
            {siblings.map((status, index) => (
              <StatusRow key={status.id} status={status} statuses={all} siblings={siblings} index={index} count={issues.filter((issue) => issue.status === status.key).length} />
            ))}
          </div>
        )
      })}
    </Section>
  )
}

function StatusRow({ status, statuses, siblings, index, count }: { status: StatusDef; statuses: StatusDef[]; siblings: StatusDef[]; index: number; count: number }) {
  const only = siblings.length === 1
  const kind = kindLabel(status.kind).toLowerCase()
  const rename = async () => {
    const name = (await prompt({ title: 'Rename status', label: 'Name', confirm: 'Rename', value: status.name }))?.trim()
    if (name && name !== status.name) void act().saveStatus({ ...status, name })
  }
  const colours = (event: MouseEvent) => {
    const entry = (label: string, color: string): MenuEntry => ({ label, icon: status.color === color ? 'check' : undefined, run: () => void act().saveStatus({ ...status, color }) })
    menuAt(event, [entry('Default colour', ''), 'divider', ...COLOURS.map((colour) => entry(colour.name, colour.value))])
  }
  const remove = async () => {
    const other = siblings.find((entry) => entry.id !== status.id)
    if (!other) return
    const message = count ? `${plural(count, 'issue moves', 'issues move')} to ${other.name}, the first other ${kind} status.` : `It has no issues. Any archived ones move to ${other.name}.`
    if (await confirm({ title: `Delete the status ${status.name}?`, message, confirm: 'Delete status', danger: true })) void act().deleteStatus(status.id)
  }
  return (
    <div className="project-row project-status">
      <StatusIcon kind={status.kind} progress={statusProgress(statuses, status)} color={status.color || undefined} />
      <span className="project-row-name">{status.name}</span>
      <span className="project-row-meta">{plural(count, 'issue')}</span>
      <span className="project-row-actions">
        <IconButton icon="edit" label={`Rename ${status.name}`} title="Rename" onClick={rename} />
        <button className="icon-btn" title="Change colour" aria-label={`Change colour of ${status.name}`} onClick={colours}>
          <span className={`project-swatch ${status.color ? '' : 'default'}`} style={status.color ? { background: status.color } : undefined} />
        </button>
        <IconButton icon="arrowUp" label={`Move ${status.name} up`} title="Move up" disabled={index === 0} onClick={() => void act().moveStatus(status.id, -1)} />
        <IconButton icon="arrowDown" label={`Move ${status.name} down`} title="Move down" disabled={index === siblings.length - 1} onClick={() => void act().moveStatus(status.id, 1)} />
        <IconButton icon="trash" label={`Delete ${status.name}`} title={only ? `A project needs at least one ${kind} status` : 'Delete'} disabled={only} onClick={remove} />
      </span>
    </div>
  )
}

const CLOSE_AFTER: [number, string][] = [[0, 'Never'], [30, '1 month'], [91, '3 months'], [182, '6 months'], [365, '1 year']]
const ARCHIVE_AFTER: [number, string][] = [[0, 'Never'], [7, '1 week'], [30, '1 month'], [91, '3 months'], [182, '6 months']]

function Automation({ project }: { project: Project }) {
  return (
    <Section title="Automation">
      <DaysSetting
        label="Close issues that haven't changed in"
        hint="Closing moves the issue to the project's first cancelled status."
        value={project.autoCloseDays}
        options={CLOSE_AFTER}
        onChange={(autoCloseDays) => void act().patchProject(project.id, { autoCloseDays })}
      />
      <DaysSetting
        label="Archive closed issues after"
        hint="Archived issues can be restored from the archive."
        value={project.autoArchiveDays}
        options={ARCHIVE_AFTER}
        onChange={(autoArchiveDays) => void act().patchProject(project.id, { autoArchiveDays })}
      />
    </Section>
  )
}

function DaysSetting({ label, hint, value, options, onChange }: { label: string; hint: string; value: number; options: [number, string][]; onChange(days: number): void }) {
  // A length set some other way still shows as what it is.
  const shown = options.some(([days]) => days === value) ? options : [...options, [value, plural(value, 'day')] as [number, string]]
  return (
    <label className="project-setting">
      <span className="project-setting-text">
        <span className="project-setting-label">{label}</span>
        <span className="hint">{hint}</span>
      </span>
      <select className="input" value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {shown.map(([days, name]) => (
          <option key={days} value={days}>
            {name}
          </option>
        ))}
      </select>
    </label>
  )
}
