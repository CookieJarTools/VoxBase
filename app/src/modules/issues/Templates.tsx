import { useEffect, useState } from 'react'
import { Icon } from '../../shell/Icon'
import { confirm } from '../../shell/store'
import type { RepeatUnit, Template } from './api'
import { GrowingText } from './Detail'
import { Dialog } from './Dialogs'
import { PriorityIcon, priorityLabel, shortDate, StatusIcon, statusesOf, statusProgress, today } from './meta'
import { pickLabels, pickPriority, pickProject, pickStatus } from './Picker'
import { useIssues } from './store'

interface Form {
  id?: number
  name: string
  projectId: number | null
  title: string
  description: string
  status: string | null
  priority: number
  estimate: number | null
  labels: number[]
  repeats: boolean
  every: number
  unit: RepeatUnit
  next: string
}

const blank = (): Form => ({ name: '', projectId: null, title: '', description: '', status: null, priority: 0, estimate: null, labels: [], repeats: false, every: 1, unit: 'week', next: today() })

const formOf = (template: Template): Form => ({
  id: template.id,
  name: template.name,
  projectId: template.projectId,
  title: template.data.title ?? '',
  description: template.data.description ?? '',
  status: template.data.status ?? null,
  priority: template.data.priority ?? 0,
  estimate: template.data.estimate ?? null,
  labels: template.data.labels ?? [],
  repeats: template.every !== null,
  every: template.every ?? 1,
  unit: template.unit ?? 'week',
  next: template.next ?? today()
})

/** "Every 2 weeks, next on 8 Dec". */
export function schedule(template: Pick<Template, 'every' | 'unit' | 'next'>): string {
  if (template.every === null || template.unit === null) return ''
  const each = template.every === 1 ? `Every ${template.unit}` : `Every ${template.every} ${template.unit}s`
  return template.next ? `${each}, next on ${shortDate(template.next)}` : each
}

/** Saved starting points for issues, and the ones that make themselves on a schedule. */
export function TemplatesDialog() {
  const open = useIssues((s) => s.templatesOpen)
  const templates = useIssues((s) => s.templates)
  const projects = useIssues((s) => s.projects)
  const [form, setForm] = useState<Form | null>(null)
  useEffect(() => {
    if (open) setForm(null)
  }, [open])
  if (!open) return null
  const store = useIssues.getState()
  const close = () => store.setTemplatesOpen(false)

  if (form) return <Editor form={form} setForm={setForm} />

  const remove = async (template: Template) => {
    const ok = await confirm({
      title: `Delete the template ${template.name}?`,
      message: template.every ? 'It stops making issues. The ones it already made are kept.' : 'Issues made from it are kept.',
      confirm: 'Delete template',
      danger: true
    })
    if (ok) void store.deleteTemplate(template.id)
  }

  return (
    <Dialog
      title="Templates"
      width={560}
      onClose={close}
      onSubmit={close}
      foot={
        <>
          <span className="hint">A template with a schedule makes a new issue each time it comes due.</span>
          <div className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={close}>
            Close
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setForm(blank())}>
            New template
          </button>
        </>
      }
    >
      <div className="dialog-head">
        <div className="dialog-title">Templates</div>
      </div>
      <div className="dialog-body template-list">
        {templates.length === 0 && (
          <div className="template-none">
            <p>No templates yet. Save the fields you set again and again, such as a bug report, or have an issue such as a weekly review make itself.</p>
          </div>
        )}
        {templates.map((template) => {
          const project = projects.find((entry) => entry.id === template.projectId)
          return (
            <div key={template.id} className="template-row">
              <Icon name={template.every ? 'refresh' : 'template'} size={15} />
              <div className="template-text">
                <span>{template.name}</span>
                <small>{[project ? project.name : 'Any project', schedule(template)].filter(Boolean).join(' · ')}</small>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  close()
                  store.compose(template.projectId === null ? undefined : { projectId: template.projectId })
                  useIssues.getState().useTemplate(template)
                }}
              >
                Use template
              </button>
              <button type="button" className="icon-btn" title="Edit template" onClick={() => setForm(formOf(template))}>
                <Icon name="edit" size={14} />
              </button>
              <button type="button" className="icon-btn" title="Delete template" onClick={() => void remove(template)}>
                <Icon name="trash" size={14} />
              </button>
            </div>
          )
        })}
      </div>
    </Dialog>
  )
}

function Editor({ form, setForm }: { form: Form; setForm(form: Form | null): void }) {
  const projects = useIssues((s) => s.projects)
  const labels = useIssues((s) => s.labels)
  const statuses = useIssues((s) => s.statuses)
  const store = useIssues.getState()
  const change = (patch: Partial<Form>) => setForm({ ...form, ...patch })
  const project = projects.find((entry) => entry.id === form.projectId)
  const own = project ? statusesOf(statuses, project.id) : []
  const status = own.find((entry) => entry.key === form.status)
  const ready = !!form.name.trim() && (!form.repeats || (!!project && !!form.next && form.every >= 1))

  const save = async () => {
    if (!ready) return
    const saved = await store.saveTemplate({
      id: form.id,
      name: form.name.trim(),
      projectId: form.projectId,
      data: { title: form.title.trim() || form.name.trim(), description: form.description, priority: form.priority, estimate: form.estimate, labels: form.labels, ...(status ? { status: status.key } : {}) },
      every: form.repeats ? form.every : null,
      unit: form.repeats ? form.unit : null,
      next: form.repeats ? form.next : null
    })
    if (saved) setForm(null)
  }

  return (
    <Dialog
      title={form.id ? 'Edit template' : 'New template'}
      width={560}
      onClose={() => setForm(null)}
      onSubmit={() => void save()}
      foot={
        <>
          <span className="hint">{form.repeats && !project ? 'Choose the project the repeating issue is made in' : ''}</span>
          <div className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={() => setForm(null)}>
            Back
          </button>
          <button type="submit" className="btn btn-primary" disabled={!ready}>
            Save template
          </button>
        </>
      }
    >
      <div className="dialog-head">
        <div className="dialog-title">{form.id ? 'Edit template' : 'New template'}</div>
      </div>
      <div className="dialog-body form-stack">
        <label className="field">
          <span className="label">Template name</span>
          <input className="input" autoFocus value={form.name} placeholder="Bug report" onChange={(event) => change({ name: event.target.value })} />
        </label>
        <label className="field">
          <span className="label">Issue title</span>
          <input className="input" value={form.title} placeholder={form.name || 'The title each new issue starts with'} onChange={(event) => change({ title: event.target.value })} />
        </label>
        <label className="field">
          <span className="label">Description</span>
          <GrowingText className="input template-description" value={form.description} placeholder="Steps to reproduce, what was expected…" onChange={(description) => change({ description })} />
        </label>
        <div className="composer-props">
          <button type="button" className="chip-btn" onClick={(event) => pickProject(event, form.projectId, (projectId) => change({ projectId, status: null }))}>
            <span className="nav-dot" style={{ ['--dot' as string]: project?.color }} />
            {project?.name ?? 'Any project'}
          </button>
          {project && form.projectId !== null && !form.repeats && (
            <button type="button" className="chip-btn" title="Let this template be used in any project" onClick={() => change({ projectId: null, status: null })}>
              <Icon name="close" size={11} />
              Any project
            </button>
          )}
          {project && (
            <button type="button" className="chip-btn" onClick={(event) => pickStatus(event, project.id, form.status, (next) => change({ status: next }))}>
              {status ? <StatusIcon kind={status.kind} progress={statusProgress(statuses, status)} color={status.color || undefined} /> : <Icon name="issues" size={13} />}
              {status?.name ?? 'Status'}
            </button>
          )}
          <button type="button" className="chip-btn" onClick={(event) => pickPriority(event, form.priority, (priority) => change({ priority }))}>
            <PriorityIcon priority={form.priority} />
            {form.priority ? priorityLabel(form.priority) : 'Priority'}
          </button>
          <button type="button" className="chip-btn" onClick={(event) => pickLabels(event, form.labels, (next) => change({ labels: next }))}>
            <Icon name="tag" size={13} />
            {form.labels.length
              ? form.labels
                  .map((id) => labels.find((entry) => entry.id === id)?.name)
                  .filter(Boolean)
                  .join(', ')
              : 'Labels'}
          </button>
          <label className="chip-btn composer-estimate">
            <Icon name="hash" size={13} />
            <input type="number" min={0} aria-label="Estimate in points" placeholder="Estimate" value={form.estimate ?? ''} onChange={(event) => change({ estimate: event.target.value === '' ? null : Math.max(0, Math.round(Number(event.target.value))) })} />
          </label>
        </div>
        <button type="button" className="switch-row" role="switch" aria-checked={form.repeats} onClick={() => change({ repeats: !form.repeats })}>
          <span className="text">
            Repeat
            <small>Make a new issue from this template on a schedule</small>
          </span>
          <span className={`switch ${form.repeats ? 'on' : ''}`} />
        </button>
        {form.repeats && (
          <div className="template-repeat">
            <label className="field">
              <span className="label">Every</span>
              <input className="input" type="number" min={1} max={365} value={form.every} onChange={(event) => change({ every: Math.max(1, Math.min(365, Math.round(Number(event.target.value) || 1))) })} />
            </label>
            <label className="field">
              <span className="label">Unit</span>
              <select className="input" value={form.unit} onChange={(event) => change({ unit: event.target.value as RepeatUnit })}>
                <option value="day">{form.every === 1 ? 'Day' : 'Days'}</option>
                <option value="week">{form.every === 1 ? 'Week' : 'Weeks'}</option>
                <option value="month">{form.every === 1 ? 'Month' : 'Months'}</option>
              </select>
            </label>
            <label className="field">
              <span className="label">Next issue on</span>
              <input className="input" type="date" value={form.next} onChange={(event) => change({ next: event.target.value })} />
            </label>
          </div>
        )}
      </div>
    </Dialog>
  )
}
