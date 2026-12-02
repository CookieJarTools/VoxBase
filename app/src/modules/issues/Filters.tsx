import type { MouseEvent, ReactNode } from 'react'
import { Icon } from '../../shell/Icon'
import { prompt } from '../../shell/store'
import type { Kind } from './api'
import { describe, FIELDS, fieldLabel, optionsFor, type Condition, type Context, type Field } from './conditions'
import { PriorityIcon, StatusIcon } from './meta'
import { anchor, type Anchor } from './Picker'
import { contextOf, useIssues, viewChanged } from './store'

/** What draws beside a filter value in the picker. */
function iconFor(field: Field, id: string | number, context: Context): ReactNode {
  switch (field) {
    case 'status': {
      const status = context.statuses.find((entry) => entry.name.trim().toLowerCase() === id)
      return status ? <StatusIcon kind={status.kind} color={status.color || undefined} /> : undefined
    }
    case 'kind':
      return <StatusIcon kind={id as Kind} />
    case 'priority':
      return <PriorityIcon priority={id as number} />
    case 'label': {
      const label = context.labels.find((entry) => entry.id === id)
      return label ? <span className="nav-dot nav-dot-round" style={{ ['--dot' as string]: label.color }} /> : <Icon name="minus" size={14} />
    }
    case 'project': {
      const project = context.projects.find((entry) => entry.id === id)
      return <span className="nav-dot" style={{ ['--dot' as string]: project?.color }} />
    }
    case 'cycle':
      return <Icon name="cycle" size={14} />
    case 'milestone':
      return <Icon name="flag" size={14} />
    default:
      return undefined
  }
}

/** Opens the list of values for one field. Ticking a value filters at once. */
export function pickValues(from: Anchor | { x: number; y: number }, field: Field) {
  const state = useIssues.getState()
  const context = contextOf(state)
  const position = from && typeof from === 'object' && 'x' in from && !('currentTarget' in from) ? (from as { x: number; y: number }) : anchor(from as Anchor)
  state.setPicker({
    ...position,
    placeholder: `Filter by ${fieldLabel(field).toLowerCase()}`,
    options: optionsFor(field, context).map((option) => ({ id: option.id, label: option.label, icon: iconFor(field, option.id, context) })),
    selected: state.conditions.find((condition) => condition.field === field)?.values ?? [],
    multi: true,
    onPick: (id) => useIssues.getState().toggleCondition(field, id as string | number)
  })
}

/** Opens the list of things to filter by, then that thing's values in the same place. */
export function pickFilter(from: Anchor) {
  const position = anchor(from)
  useIssues.getState().setPicker({
    ...position,
    placeholder: 'Filter by…',
    options: FIELDS.map((field) => ({ id: field.id, label: field.label })),
    selected: [],
    onPick: (id) => pickValues(position, id as Field)
  })
}

export async function saveViewAs() {
  const name = await prompt({ title: 'Save as a view', label: 'View name', placeholder: 'Urgent bugs', confirm: 'Save view' })
  if (name) void useIssues.getState().saveView(name)
}

/** The filters in force, each one a chip that can be flipped, changed or removed. */
export function FilterChips() {
  const conditions = useIssues((s) => s.conditions)
  const isView = useIssues((s) => s.scope.kind === 'view')
  const changed = useIssues(viewChanged)
  const data = useIssues((s) => s)
  const store = useIssues.getState()
  if (conditions.length === 0 && !changed) return null
  const context = contextOf(data)

  const chip = (condition: Condition, index: number) => {
    const text = describe(condition, context)
    // "Priority is Urgent or High": the name, the verb, then the values.
    const verb = condition.not ? 'is not' : 'is'
    const values = text.slice(text.indexOf(` ${verb} `) + verb.length + 2)
    return (
      <span key={condition.field} className="filter-chip">
        <span className="filter-chip-field">{fieldLabel(condition.field)}</span>
        <button title={condition.not ? 'Change to “is”' : 'Change to “is not”'} onClick={() => store.setCondition(index, { not: !condition.not })}>
          {verb}
        </button>
        <button title="Change the values" onClick={(event: MouseEvent) => pickValues(event, condition.field)}>
          {values}
        </button>
        <button className="filter-chip-remove" title="Remove this filter" aria-label={`Remove the filter: ${text}`} onClick={() => store.setCondition(index, null)}>
          <Icon name="close" size={11} />
        </button>
      </span>
    )
  }

  return (
    <div className="issue-filters">
      {conditions.map(chip)}
      <button className="icon-btn" title="Add a filter" onClick={pickFilter}>
        <Icon name="plus" size={14} />
      </button>
      <span className="issue-filters-gap" />
      {conditions.length > 0 && (
        <button className="btn btn-ghost btn-sm" onClick={store.clearFilters}>
          Clear filters
        </button>
      )}
      {isView && changed && (
        <button className="btn btn-sm" onClick={() => void store.saveView()}>
          Save changes to view
        </button>
      )}
      {(conditions.length > 0 || isView) && (
        <button className="btn btn-sm" onClick={() => void saveViewAs()}>
          {isView ? 'Save as new view' : 'Save as view'}
        </button>
      )}
    </div>
  )
}
