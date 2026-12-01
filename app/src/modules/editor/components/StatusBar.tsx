import { nextDiagnostic } from '@codemirror/lint'
import { Icon } from '../../../shell/Icon'
import { getView } from '../editor/views'
import { shortcutLabel } from '../keymap/keymap'
import { languageFor } from '../lib/languages'
import { serverFor } from '../lsp/servers'
import { openInGit, useGit } from '../git/store'
import { usePanel } from '../store/panel'
import { useStore } from '../store/store'

/** The strip under the editor: the language server, problems in the file, and where the cursor is. */
export function StatusBar() {
  const root = useStore((s) => s.root)
  const active = useStore((s) => s.active)
  const cursor = useStore((s) => s.cursor)
  const servers = useStore((s) => s.servers)
  const toast = useStore((s) => s.toast)
  const lang = active ? languageFor(active) : null
  const serverDef = active ? serverFor(active) : null
  const server = serverDef ? servers[serverDef.key] : undefined
  const problems = useStore((s) => (s.active ? s.problems[s.active] : undefined))
  const terminalOpen = usePanel((s) => s.open)

  return (
    <footer className="ed-statusbar">
      {serverDef && (
        <button
          className="ed-sb-item"
          title={server?.message ?? serverDef.label}
          onClick={() =>
            server?.state === 'missing' || server?.state === 'failed'
              ? useStore.getState().setSettingsOpen(true, 'languages')
              : toast(server?.message ?? `${serverDef.label} starts when you open a ${lang!.label} file.`)
          }
        >
          <span className={`ed-sb-dot ${server?.state ?? ''}`} />
          {server?.state === 'missing' ? `${serverDef.label} not installed` : (server?.message ?? serverDef.label)}
        </button>
      )}
      {problems && problems.errors + problems.warnings + problems.infos > 0 && (
        <button
          className="ed-sb-item ed-sb-problems"
          title={`Next problem (${shortcutLabel('problems.next')}) · list them (${shortcutLabel('problems.list') || 'Find action'})`}
          onClick={() => {
            const view = getView(active)
            if (view) nextDiagnostic(view)
            view?.focus()
          }}
        >
          {problems.errors > 0 && <span className="ed-sb-err">● {problems.errors}</span>}
          {problems.warnings > 0 && <span className="ed-sb-warn">▲ {problems.warnings}</span>}
          {problems.infos > 0 && <span className="ed-sb-info">◆ {problems.infos}</span>}
        </button>
      )}
      <div className="ed-sb-spacer" />
      <BranchChip />
      {cursor && active && (
        <button className="ed-sb-item" title={`Go to line ${shortcutLabel('nav.line')}`} onClick={() => useStore.getState().openPalette('line')}>
          Ln {cursor.line}, Col {cursor.col}
        </button>
      )}
      {lang && <span className="ed-sb-item">{lang.label}</span>}
      {root && (
        <button className={`ed-sb-item${terminalOpen ? ' on' : ''}`} title={`Terminal ${shortcutLabel('view.terminal')}`} onClick={() => usePanel.getState().toggle('terminal')}>
          <Icon name="terminal" size={12} /> Terminal
        </button>
      )}
      <button className="ed-sb-item" title={`Editor settings ${shortcutLabel('app.settings')}`} onClick={() => useStore.getState().setSettingsOpen(true)}>
        <Icon name="settings" size={12} />
      </button>
    </footer>
  )
}

/** The branch the open folder is on. Committing, pushing and branches are the Git module's, a click away. */
function BranchChip() {
  const status = useGit((s) => s.status)
  if (!status) return null
  return (
    <button className="ed-sb-item" title={`${status.upstream ? `Tracking ${status.upstream}. ` : ''}Open this repository in Git ${shortcutLabel('git.commit')}`} onClick={openInGit}>
      <Icon name="branch" size={12} />
      {status.branch ?? 'detached'}
      {status.ahead > 0 && <span className="ed-sb-ab">↑{status.ahead}</span>}
      {status.behind > 0 && <span className="ed-sb-ab">↓{status.behind}</span>}
    </button>
  )
}
