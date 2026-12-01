import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Icon } from '../../shell/Icon'
import { GrowingText } from './Detail'
import { addDays, COLOURS, cycleName, PriorityIcon, priorityLabel, shortDate, StatusIcon, statusesOf, statusProgress, today } from './meta'
import { anchor, pickCycle, pickLabels, pickMilestone, pickPriority, pickProject, pickStatus } from './Picker'
import { useIssues } from './store'

export function Dialog({ title, width, onClose, onSubmit, children, foot }: { title: string; width: number; onClose(): void; onSubmit(): void; children: ReactNode; foot: ReactNode }) {
  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSubmit()
  }
  return (
    <div className="overlay top" onMouseDown={onClose}>
      <form
        className="dialog"
        style={{ width: `min(${width}px, 92vw)` }}
        role="dialog"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={submit}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
          else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) onSubmit()
        }}
      >
        {children}
        <div className="dialog-foot">{foot}</div>
      </form>
    </div>
  )
}

/** New issue. What is typed stays in the store, so closing the dialog by accident loses nothing. */
export function Composer() {
  const open = useIssues((s) => s.composing)
  const draft = useIssues((s) => s.draft)
  const projects = useIssues((s) => s.projects)
  const labels = useIssues((s) => s.labels)
  const cycles = useIssues((s) => s.cycles)
  const statuses = useIssues((s) => s.statuses)
  const milestones = useIssues((s) => s.milestones)
  const templates = useIssues((s) => s.templates)
  const parent = useIssues((s) => (s.draft.parentId === null ? undefined : s.issues.find((entry) => entry.id === s.draft.parentId)))
  const store = useIssues.getState()
  if (!open) return null

  const project = projects.find((entry) => entry.id === draft.projectId)
  const cycle = cycles.find((entry) => entry.id === draft.cycleId)
  const milestone = milestones.find((entry) => entry.id === draft.milestoneId)
  const ready = !!project && !!draft.title.trim()
  // With no status chosen, a new issue takes the project's first.
  const own = project ? statusesOf(statuses, project.id) : []
  const status = own.find((entry) => entry.key === draft.status) ?? own[0]
  // Templates for this project, and those that go anywhere.
  const usable = templates.filter((template) => template.projectId === null || template.projectId === draft.projectId)
  const pickTemplate = (event: React.MouseEvent) =>
    store.setPicker({
      ...anchor(event),
      placeholder: 'Start from a template',
      options: usable.map((template) => ({ id: template.id, label: template.name, hint: template.every ? 'Repeats' : undefined })),
      selected: [],
      onPick: (id) => {
        const template = usable.find((entry) => entry.id === id)
        if (template) useIssues.getState().useTemplate(template)
      }
    })

  return (
    <Dialog
      title="New issue"
      width={640}
      onClose={store.closeComposer}
      onSubmit={() => ready && void store.submitDraft()}
      foot={
        <>
          <span className="hint">{draft.title.trim() ? '' : 'Give the issue a title to create it'}</span>
          <div className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={store.closeComposer}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!ready} title="Ctrl Enter">
            Create issue
          </button>
        </>
      }
    >
      <div className="composer-head">
        <button type="button" className="chip-btn" onClick={(event) => pickProject(event, draft.projectId, (projectId) => store.setDraft({ projectId, cycleId: null, milestoneId: null, status: null }))}>
          <span className="nav-dot" style={{ ['--dot' as string]: project?.color }} />
          {project?.name ?? 'Choose a project'}
        </button>
        <Icon name="chevron" size={12} />
        <span>{parent ? `New sub-issue of ${parent.key}` : 'New issue'}</span>
        {parent && (
          <button type="button" className="chip-btn composer-from" title="Make this an issue of its own instead" onClick={() => store.setDraft({ parentId: null })}>
            <Icon name="layers" size={12} />
            Under {parent.key}
            <Icon name="close" size={11} />
          </button>
        )}
        {draft.from && (
          <button type="button" className="chip-btn composer-from" title="The issue will be linked to this. Click to remove the link." onClick={() => store.setDraft({ from: null })}>
            <Icon name="link" size={12} />
            Linked to {draft.from.split(':', 1)[0]}
            <Icon name="close" size={11} />
          </button>
        )}
        <div className="spacer" />
        {usable.length > 0 && (
          <button type="button" className="chip-btn" onClick={pickTemplate}>
            <Icon name="template" size={13} />
            Template
          </button>
        )}
      </div>
      <div className="composer-body">
        <input className="composer-title" aria-label="Title" autoFocus placeholder="Issue title" value={draft.title} onChange={(event) => store.setDraft({ title: event.target.value })} />
        <GrowingText className="composer-description" aria-label="Description" placeholder="Add a description…" value={draft.description} onChange={(description) => store.setDraft({ description })} />
        <div className="composer-props">
          {project && status && (
            <button type="button" className="chip-btn" onClick={(event) => pickStatus(event, project.id, status.key, (next) => store.setDraft({ status: next }))}>
              <StatusIcon kind={status.kind} progress={statusProgress(statuses, status)} color={status.color || undefined} />
              {status.name}
            </button>
          )}
          <button type="button" className="chip-btn" onClick={(event) => pickPriority(event, draft.priority, (priority) => store.setDraft({ priority }))}>
            <PriorityIcon priority={draft.priority} />
            {draft.priority ? priorityLabel(draft.priority) : 'Priority'}
          </button>
          <button type="button" className="chip-btn" onClick={(event) => pickLabels(event, draft.labels, (next) => store.setDraft({ labels: next }))}>
            <Icon name="tag" size={13} />
            {draft.labels.length
              ? draft.labels
                  .map((id) => labels.find((entry) => entry.id === id)?.name)
                  .filter(Boolean)
                  .join(', ')
              : 'Labels'}
          </button>
          {project && (
            <button type="button" className="chip-btn" onClick={(event) => pickCycle(event, project.id, draft.cycleId, (cycleId) => store.setDraft({ cycleId }))}>
              <Icon name="cycle" size={13} />
              {cycle ? cycleName(cycle) : 'Cycle'}
            </button>
          )}
          {project && milestones.some((entry) => entry.projectId === project.id) && (
            <button type="button" className="chip-btn" onClick={(event) => pickMilestone(event, project.id, draft.milestoneId, (milestoneId) => store.setDraft({ milestoneId }))}>
              <Icon name="flag" size={13} />
              {milestone ? milestone.name : 'Milestone'}
            </button>
          )}
          <label className="chip-btn composer-estimate">
            <Icon name="hash" size={13} />
            <input type="number" min={0} aria-label="Estimate in points" placeholder="Estimate" value={draft.estimate ?? ''} onChange={(event) => store.setDraft({ estimate: event.target.value === '' ? null : Math.max(0, Math.round(Number(event.target.value))) })} />
          </label>
          <label className="chip-btn">
            <Icon name="calendar" size={13} />
            <span>{draft.due ? shortDate(draft.due) : 'Due date'}</span>
            <input type="date" className="chip-date" aria-label="Due date" value={draft.due ?? ''} onChange={(event) => store.setDraft({ due: event.target.value || null })} />
          </label>
        </div>
      </div>
    </Dialog>
  )
}

/** Suggests a key from a name: "Voxear Launcher" gives VL, "VoxBase" gives VOX. */
function keyFrom(name: string): string {
  const words = name.toUpperCase().match(/[A-Z0-9]+/g) ?? []
  const key = words.length > 1 ? words.map((word) => word[0]).join('') : (words[0] ?? '').slice(0, 3)
  return key.replace(/^[0-9]+/, '').slice(0, 6)
}

export function ProjectDialog() {
  const dialog = useIssues((s) => s.projectDialog)
  const count = useIssues((s) => s.projects.length)
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [keyTouched, setKeyTouched] = useState(false)
  const [color, setColor] = useState(COLOURS[0].value)

  useEffect(() => {
    if (!dialog) return
    setName(dialog.project?.name ?? '')
    setKey(dialog.project?.key ?? '')
    setKeyTouched(false)
    setColor(dialog.project?.color ?? COLOURS[count % COLOURS.length].value)
  }, [dialog, count])

  if (!dialog) return null
  const store = useIssues.getState()
  const editing = dialog.project
  const shownKey = editing ? editing.key : keyTouched ? key : keyFrom(name)
  const keyValid = /^[A-Z][A-Z0-9]{1,5}$/.test(shownKey)
  const ready = !!name.trim() && keyValid
  const close = () => store.setProjectDialog(null)

  return (
    <Dialog
      title={editing ? 'Edit project' : 'New project'}
      width={440}
      onClose={close}
      onSubmit={() => ready && void store.saveProject(editing, name.trim(), shownKey, color)}
      foot={
        <>
          <div className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!ready}>
            {editing ? 'Save project' : 'Create project'}
          </button>
        </>
      }
    >
      <div className="dialog-head">
        <div className="dialog-title">{editing ? 'Edit project' : 'New project'}</div>
      </div>
      <div className="dialog-body form-stack">
        <label className="field">
          <span className="label">Name</span>
          <input className="input" autoFocus value={name} placeholder="VoxBase" onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="field">
          <span className="label">Key</span>
          <input
            className="input mono"
            value={shownKey}
            disabled={!!editing}
            placeholder="VOX"
            maxLength={6}
            aria-describedby="project-key-hint"
            onChange={(event) => {
              setKeyTouched(true)
              setKey(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
            }}
          />
          <span id="project-key-hint" className={keyTouched && !keyValid ? 'error-text' : 'hint'}>
            {editing
              ? "A key can't change once issues carry it."
              : keyTouched && !keyValid
                ? 'Use 2 to 6 letters or digits, starting with a letter.'
                : `Issues are numbered ${shownKey || 'KEY'}-1, ${shownKey || 'KEY'}-2 and so on.`}
          </span>
        </label>
        <div className="field">
          <span className="label">Colour</span>
          <div className="swatches" role="radiogroup" aria-label="Colour">
            {COLOURS.map((colour) => (
              <button
                key={colour.value}
                type="button"
                role="radio"
                aria-checked={color === colour.value}
                title={colour.name}
                className={`swatch ${color === colour.value ? 'on' : ''}`}
                style={{ ['--dot' as string]: colour.value }}
                onClick={() => setColor(colour.value)}
              />
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  )
}

export function CycleDialog() {
  const dialog = useIssues((s) => s.cycleDialog)
  const cycles = useIssues((s) => s.cycles)
  const [name, setName] = useState('')
  const [starts, setStarts] = useState(today())
  const [ends, setEnds] = useState(today())

  useEffect(() => {
    if (!dialog) return
    if (dialog.cycle) {
      setName(dialog.cycle.name)
      setStarts(dialog.cycle.starts)
      setEnds(dialog.cycle.ends)
      return
    }
    // A new cycle follows the project's last one, and runs two weeks.
    const last = cycles.filter((cycle) => cycle.projectId === dialog.projectId).reduce((latest, cycle) => (cycle.ends > latest ? cycle.ends : latest), '')
    const start = last && last >= today() ? addDays(last, 1) : today()
    setName('')
    setStarts(start)
    setEnds(addDays(start, 13))
  }, [dialog, cycles])

  if (!dialog) return null
  const store = useIssues.getState()
  const editing = dialog.cycle
  const ordered = !!starts && !!ends && starts <= ends
  const close = () => store.setCycleDialog(null)

  return (
    <Dialog
      title={editing ? 'Edit cycle' : 'New cycle'}
      width={440}
      onClose={close}
      onSubmit={() => ordered && void store.saveCycle(dialog.projectId, editing, name.trim(), starts, ends)}
      foot={
        <>
          <div className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!ordered}>
            {editing ? 'Save cycle' : 'Create cycle'}
          </button>
        </>
      }
    >
      <div className="dialog-head">
        <div className="dialog-title">{editing ? 'Edit cycle' : 'New cycle'}</div>
      </div>
      <div className="dialog-body form-stack">
        <label className="field">
          <span className="label">Name</span>
          <input className="input" autoFocus value={name} placeholder="Optional. Cycles are numbered if you leave this empty." onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="form-pair">
          <label className="field">
            <span className="label">Starts</span>
            <input className="input" type="date" value={starts} onChange={(event) => setStarts(event.target.value)} />
          </label>
          <label className="field">
            <span className="label">Ends</span>
            <input className="input" type="date" value={ends} min={starts} onChange={(event) => setEnds(event.target.value)} />
          </label>
        </div>
        {!ordered && <span className="error-text">The end date is before the start date. Pick an end date on or after {starts ? shortDate(starts) : 'the start'}.</span>}
      </div>
    </Dialog>
  )
}
