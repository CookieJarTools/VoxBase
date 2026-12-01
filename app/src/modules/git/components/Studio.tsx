import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon, type IconName } from '../../../shell/Icon'
import { actionsFor } from '../../../shell/links'
import { confirm, menuAt, type MenuEntry } from '../../../shell/store'
import { joinPath } from '../git/exec'
import { isBaseBranch } from '../lib/refs'
import { filterRefs } from '../lib/search'
import { changeCount, useGit, type StudioResult } from '../store'
import type { FileChangeType } from '../types'
import { Dialog } from './Dialog'
import { DiffView } from './DiffView'
import { Resizer, useSize } from './Resizer'

const CHANGE_LABEL: Record<FileChangeType, { label: string; tone: string }> = {
  added: { label: 'New', tone: 'add' },
  untracked: { label: 'New', tone: 'add' },
  modified: { label: 'Edited', tone: 'mod' },
  renamed: { label: 'Renamed', tone: 'mod' },
  deleted: { label: 'Deleted', tone: 'del' },
  conflicted: { label: 'Needs fixing', tone: 'del' }
}

type StepKey = 'pull' | 'branch' | 'save' | 'finish'

interface ActionDef {
  key: StepKey
  icon: IconName
  title: string
  subtitle: string
  blurb: string
  cta: string
  needsInput?: 'branch' | 'message'
  inputLabel?: string
  placeholder?: string
}

const ACTIONS: ActionDef[] = [
  { key: 'pull', icon: 'download', title: 'Get the latest', subtitle: "Everyone else's newest changes", blurb: "Bring in everyone else's newest changes so you're up to date.", cta: 'Get the latest' },
  {
    key: 'branch',
    icon: 'sparkle',
    title: 'Start new work',
    subtitle: 'A fresh space for your changes',
    blurb: 'Make a fresh space so your changes stay separate until they are finished.',
    cta: 'Start working',
    needsInput: 'branch',
    inputLabel: 'What are you working on?',
    placeholder: 'new character textures'
  },
  {
    key: 'save',
    icon: 'upload',
    title: 'Save my work',
    subtitle: 'Save and upload your changes',
    blurb: "Save what you changed and upload it, so it's backed up and your team can see it.",
    cta: 'Save and upload',
    needsInput: 'message',
    inputLabel: 'What did you change?',
    placeholder: 'repainted the armour'
  },
  {
    key: 'finish',
    icon: 'flag',
    title: 'Send for review',
    subtitle: 'Ask a teammate to add your work',
    blurb: 'Open a pull request so a teammate can review your work and add it to the main project. This never changes the project by itself.',
    cta: 'Create pull request'
  }
]

/** Minimal Mode: the repository in plain words, for people who don't know git. */
export function Studio() {
  const git = useGit(useShallow((s) => ({ repo: s.repo, status: s.status, refs: s.refs, busy: s.busy, favourites: s.favourites })))
  const actions = useGit.getState()
  const [active, setActive] = useState<ActionDef | null>(null)
  const [text, setText] = useState('')
  const [baseBranch, setBaseBranch] = useState('')
  const [result, setResult] = useState<StudioResult | null>(null)
  const [running, setRunning] = useState(false)
  const [query, setQuery] = useState('')
  const [viewFile, setViewFile] = useState<string | null>(null)
  const sidebarW = useSize('studioSidebarW', 260)

  const repoPath = git.repo?.path ?? ''
  const branch = git.repo?.head.branch ?? '—'
  const onPrimary = isBaseBranch(branch)
  const behind = git.repo?.head.behind ?? 0
  const ahead = git.repo?.head.ahead ?? 0
  const changed = changeCount(git.status)
  const conflicts = git.status?.conflicted.length ?? 0

  // Fetch now and then, so "Get the latest" tells the truth.
  useEffect(() => {
    if (!repoPath) return
    const poll = () => void useGit.getState().pollUpdates()
    poll()
    const timer = setInterval(poll, 120000)
    return () => clearInterval(timer)
  }, [repoPath])

  const changes = useMemo(() => {
    if (!git.status) return []
    const all = [...git.status.conflicted, ...git.status.unstaged, ...git.status.staged]
    return all.filter((file, index) => all.findIndex((other) => other.path === file.path) === index)
  }, [git.status])

  const faved = useMemo(() => new Set(git.favourites.branches[repoPath] ?? []), [git.favourites, repoPath])
  const allLocalNames = useMemo(() => git.refs.filter((ref) => ref.type === 'localBranch').map((ref) => ref.name), [git.refs])
  const localBranches = useMemo(() => filterRefs(git.refs.filter((ref) => ref.type === 'localBranch'), query), [git.refs, query])
  const favourites = localBranches.filter((ref) => faved.has(ref.name))
  const yourWork = localBranches.filter((ref) => !faved.has(ref.name) && !isBaseBranch(ref.name))
  const projectBranches = localBranches.filter((ref) => !faved.has(ref.name) && isBaseBranch(ref.name))

  const banner: { tone: string; icon: IconName; text: string } = conflicts
    ? { tone: 'warn', icon: 'alert', text: `${conflicts} file${conflicts === 1 ? ' needs' : 's need'} fixing before you can continue.` }
    : changed
      ? { tone: 'info', icon: 'info', text: `You have ${changed} unsaved change${changed === 1 ? '' : 's'}. Use Save my work to keep ${changed === 1 ? 'it' : 'them'} safe.` }
      : behind
        ? { tone: 'accent', icon: 'download', text: `There ${behind === 1 ? 'is' : 'are'} ${behind} new change${behind === 1 ? '' : 's'} to get. Use Get the latest.` }
        : ahead
          ? { tone: 'info', icon: 'info', text: "Your saved work isn't uploaded yet. Use Save my work to upload it." }
          : { tone: 'ok', icon: 'check', text: 'Everything is saved and up to date.' }

  const open = (step: ActionDef) => {
    setActive(step)
    setText('')
    if (step.key === 'branch') setBaseBranch(allLocalNames.find(isBaseBranch) ?? branch)
    setResult(null)
  }
  const close = () => {
    setActive(null)
    setResult(null)
    setText('')
  }

  const runStep = async () => {
    if (!active || running) return
    setRunning(true)
    const outcome = active.key === 'pull' ? await actions.studioPull() : active.key === 'branch' ? await actions.studioNewBranch(text, baseBranch) : active.key === 'save' ? await actions.studioSave(text) : await actions.studioFinish()
    setRunning(false)
    setResult(outcome)
  }

  const switchTo = async (name: string) => {
    if (name === branch) return
    if (changed > 0) {
      const ok = await confirm({ title: `Switch to ${name}?`, message: `You have ${changed} unsaved change${changed === 1 ? '' : 's'}. They come along if they fit; otherwise you'll be asked to put them aside first.`, confirm: 'Switch' })
      if (!ok) return
    }
    await actions.checkout(name)
  }

  const undoChange = async (path: string) => {
    const ok = await confirm({ title: 'Undo this change?', message: `Your changes to ${path} are thrown away. This can't be undone.`, confirm: 'Undo change', danger: true })
    if (!ok) return
    await actions.discard(path)
    setViewFile(null)
  }

  const branchMenu = (name: string): MenuEntry[] => [
    { label: faved.has(name) ? 'Remove from favourites' : 'Add to favourites', icon: 'star', run: () => actions.toggleFav('branch', name) },
    ...(name === branch ? [] : ([{ label: 'Switch to this', icon: 'branch', run: () => switchTo(name) }] as MenuEntry[])),
    'divider',
    { label: 'Rename', icon: 'edit', run: () => actions.renameBranch(name) },
    { label: 'Copy name', icon: 'copy', run: () => actions.copy(name, 'name') },
    ...actionsFor(`branch:${repoPath}@${name}`),
    ...(name === branch ? [] : (['divider', { label: 'Delete', icon: 'trash', danger: true, run: () => actions.deleteBranch(name) }] as MenuEntry[]))
  ]

  const branchRow = (name: string) => (
    <button
      key={name}
      className={`nav-item git-ref ${name === branch ? 'current' : ''}`}
      onDoubleClick={() => switchTo(name)}
      onContextMenu={(event) => menuAt(event, branchMenu(name))}
      title={name === branch ? `${name}: you are here` : `${name}: double-click to switch, right-click for more`}
    >
      <Icon name="branch" size={14} />
      <span className="nav-label">{name}</span>
      {faved.has(name) && <Icon name="star" size={11} filled className="git-star" />}
      {name === branch && <span className="git-current-dot" />}
    </button>
  )

  return (
    <div className="git-split git-studio">
      <aside className="git-side git-studio-side" style={{ width: sidebarW }}>
        <div className="git-section-head">
          <Icon name="branch" size={14} />
          <span>Your work</span>
        </div>
        <div className="search git-nav-search">
          <Icon name="search" size={14} />
          <input value={query} placeholder="Find work" aria-label="Find work" onChange={(event) => setQuery(event.target.value)} />
        </div>
        <div className="scroll git-studio-branches">
          {favourites.length > 0 && <div className="nav-heading">Favourites</div>}
          {favourites.map((ref) => branchRow(ref.name))}
          {yourWork.length > 0 && <div className="nav-heading">Your work</div>}
          {yourWork.map((ref) => branchRow(ref.name))}
          {projectBranches.length > 0 && <div className="nav-heading">Project branches</div>}
          {projectBranches.map((ref) => branchRow(ref.name))}
          {localBranches.length === 0 && <div className="git-nav-empty">No work found</div>}
        </div>
      </aside>

      <Resizer axis="x" sizeKey="studioSidebarW" def={260} min={200} max={420} dir={1} />

      <div className="git-pane git-studio-main scroll">
        <header className="git-studio-head">
          <div>
            <h2>{git.repo?.name ?? 'No project'}</h2>
            <p>
              You're working on <strong>{onPrimary ? 'the main project' : branch}</strong>
            </p>
          </div>
          <button className="btn" onClick={() => actions.setNoobMode(false)}>
            Switch to full mode
          </button>
        </header>

        <div className={`git-studio-banner ${banner.tone}`}>
          <Icon name={banner.icon} size={15} />
          {banner.text}
        </div>

        <div className="git-studio-actions">
          {ACTIONS.map((action) => {
            const isPull = action.key === 'pull'
            const upToDate = isPull && behind === 0
            return (
              <div key={action.key} className={`git-studio-action ${isPull && behind > 0 ? 'important' : ''} ${upToDate ? 'muted' : ''}`}>
                <span className="git-studio-action-icon">
                  <Icon name={action.icon} size={18} />
                </span>
                <div className="git-studio-action-text">
                  <span>{action.title}</span>
                  <small>{isPull ? (upToDate ? "You're up to date" : `${behind} new change${behind === 1 ? '' : 's'} waiting`) : action.subtitle}</small>
                </div>
                <button className={`btn ${isPull && behind > 0 ? 'btn-primary' : ''}`} disabled={upToDate || !!git.busy} onClick={() => open(action)}>
                  {isPull ? (upToDate ? 'Up to date' : `Get ${behind} change${behind === 1 ? '' : 's'}`) : action.cta}
                </button>
              </div>
            )
          })}
        </div>

        <div className="git-section-head">
          <span>What you've changed</span>
          <span className="git-count">{changes.length || ''}</span>
        </div>
        {changes.length === 0 ? (
          <div className="git-hint">Nothing changed yet: your work is saved.</div>
        ) : (
          <div className="git-studio-changes">
            {changes.map((file) => {
              const kind = CHANGE_LABEL[file.type]
              return (
                <div
                  key={file.path}
                  className="git-studio-change"
                  onContextMenu={(event) => menuAt(event, [{ label: 'Copy path', icon: 'copy', run: () => actions.copy(file.path, 'path') }, ...actionsFor(`file:${joinPath(repoPath, file.path)}`)])}
                >
                  <span className={`git-studio-tag ${kind.tone}`}>{kind.label}</span>
                  <span className="git-file-path" title={file.path}>
                    {file.path}
                  </span>
                  <button
                    className="btn btn-sm btn-ghost"
                    onClick={() => {
                      void actions.selectWorkingFile(file.path, file.staged)
                      setViewFile(file.path)
                    }}
                  >
                    View
                  </button>
                  <button className="btn btn-sm btn-ghost" onClick={() => undoChange(file.path)} title="Throw this change away">
                    <Icon name="undo" size={13} />
                    Undo
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {viewFile && (
        <Dialog
          icon="diff"
          wide
          title={<span className="mono">{viewFile}</span>}
          onClose={() => setViewFile(null)}
          foot={
            <>
              <div className="spacer" />
              <button className="btn btn-danger" onClick={() => undoChange(viewFile)}>
                <Icon name="undo" size={13} />
                Undo this change
              </button>
              <button className="btn" onClick={() => setViewFile(null)}>
                Close
              </button>
            </>
          }
        >
          <div className="git-studio-diff">
            <DiffView />
          </div>
        </Dialog>
      )}

      {active && (
        <Dialog icon={active.icon} title={active.title} onClose={close}>
          {!result ? (
            <div className="dialog-body git-form">
              <p className="git-dialog-note">{active.blurb}</p>
              {active.key === 'branch' && (
                <label className="field">
                  <span className="label">Start from</span>
                  <select className="input" value={baseBranch} onChange={(event) => setBaseBranch(event.target.value)}>
                    {allLocalNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                        {isBaseBranch(name) ? '  (main project)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {active.needsInput && (
                <label className="field">
                  <span className="label">{active.inputLabel}</span>
                  {active.needsInput === 'message' ? (
                    <textarea className="input" autoFocus rows={3} value={text} placeholder={active.placeholder} onChange={(event) => setText(event.target.value)} />
                  ) : (
                    <input className="input" autoFocus value={text} placeholder={active.placeholder} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void runStep()} />
                  )}
                </label>
              )}
              <button className="btn btn-primary git-studio-go" onClick={runStep} disabled={running}>
                <Icon name={running ? 'spinner' : 'check'} size={14} className={running ? 'spin' : undefined} />
                {running ? (git.busy ?? 'Working…') : active.cta}
              </button>
            </div>
          ) : (
            <div className={`dialog-body git-studio-result ${result.ok ? 'ok' : result.needsHuman ? 'warn' : 'bad'}`}>
              <Icon name={result.ok ? 'check' : 'alert'} size={28} strokeWidth={1.5} />
              <p>{result.message}</p>
              {result.needsGhInstall ? (
                <div className="empty-actions">
                  <button
                    className="btn btn-primary"
                    disabled={running}
                    onClick={async () => {
                      setRunning(true)
                      const installed = await actions.installGithubCli()
                      setRunning(false)
                      setResult(
                        installed
                          ? { ok: false, needsGhAuth: true, message: 'The GitHub CLI is installed. Now sign in to GitHub to finish.' }
                          : { ok: false, needsHuman: true, message: "It couldn't be installed automatically. You can get it from cli.github.com." }
                      )
                    }}
                  >
                    <Icon name={running ? 'spinner' : 'download'} size={14} className={running ? 'spin' : undefined} />
                    {running ? 'Installing…' : 'Install the GitHub CLI'}
                  </button>
                  <button className="btn" onClick={close}>
                    Not now
                  </button>
                </div>
              ) : result.needsGhAuth ? (
                <div className="empty-actions">
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      actions.githubSignIn()
                      close()
                    }}
                  >
                    Sign in to GitHub
                  </button>
                  <button className="btn" onClick={close}>
                    Not now
                  </button>
                </div>
              ) : (
                <div className="empty-actions">
                  <button className="btn btn-primary" onClick={close} autoFocus>
                    {result.ok ? 'Done' : 'Close'}
                  </button>
                </div>
              )}
            </div>
          )}
        </Dialog>
      )}
    </div>
  )
}
