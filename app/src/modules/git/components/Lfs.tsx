import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { actionsFor } from '../../../shell/links'
import { confirm, menuAt, type MenuEntry } from '../../../shell/store'
import { joinPath } from '../git/exec'
import { suggestPatterns } from '../lib/lfs-suggest'
import { filterPaths } from '../lib/search'
import { useGit } from '../store'
import { Resizer, useSize } from './Resizer'

const FILE_LIMIT = 500

const INSTALL_HINT = navigator.userAgent.includes('Windows') ? 'winget install GitHub.GitLFS' : navigator.userAgent.includes('Mac OS') ? 'brew install git-lfs' : 'sudo pacman -S git-lfs   (or apt install git-lfs, dnf install git-lfs)'

/** Git LFS: what is tracked, and rules for tracking more. */
export function Lfs() {
  const git = useGit(
    useShallow((s) => ({ repoPath: s.repo?.path ?? '', status: s.lfsStatus, rules: s.lfsRules, files: s.lfsFiles, tracked: s.lfsTrackedFiles, loading: s.lfsLoading }))
  )
  const { loadLfs, trackLfs, untrackLfs, lfsSetup, copy } = useGit.getState()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [custom, setCustom] = useState('')
  const rulesW = useSize('lfsRulesW', 340)

  useEffect(() => void loadLfs(), [loadLfs, git.repoPath])

  const matches = useMemo(() => filterPaths(git.files, query), [git.files, query])
  const suggestions = useMemo(() => (selected ? suggestPatterns(selected) : []), [selected])
  const trackedSet = useMemo(() => new Set(git.rules.map((rule) => rule.pattern)), [git.rules])
  const inLfs = useMemo(() => new Set(git.tracked), [git.tracked])

  const track = async (pattern: string) => {
    if (!pattern || trackedSet.has(pattern)) return
    const ok = await confirm({ title: 'Track in Git LFS?', message: `Files matching ${pattern} are stored in Git LFS from now on. Files already committed stay as they are.`, confirm: 'Track' })
    if (ok) await trackLfs(pattern)
  }

  const untrack = async (pattern: string) => {
    const ok = await confirm({
      title: 'Stop tracking this pattern?',
      message: `Removes the LFS rule ${pattern}. Files already committed stay in LFS; new files that match are stored in git itself.`,
      confirm: 'Remove rule',
      danger: true
    })
    if (ok) await untrackLfs(pattern)
  }

  const fileMenu = (file: string): MenuEntry[] => [
    ...suggestPatterns(file)
      .filter((suggestion) => !trackedSet.has(suggestion.pattern))
      .map((suggestion): MenuEntry => ({ label: `Track: ${suggestion.label.toLowerCase()} (${suggestion.pattern})`, icon: 'plus', run: () => track(suggestion.pattern) })),
    'divider',
    { label: 'Copy path', icon: 'copy', run: () => copy(file, 'path') },
    ...actionsFor(`file:${joinPath(git.repoPath, file)}`)
  ]

  if (!git.status) return <div className="git-hint">{git.loading ? 'Checking Git LFS…' : 'Git LFS could not be checked.'}</div>

  if (!git.status.installed) {
    return (
      <div className="empty">
        <Icon className="empty-art" name="database" size={30} strokeWidth={1.4} />
        <h2>Git LFS isn't installed</h2>
        <p>Large File Storage keeps big binaries (art, textures, audio, video) out of the main history so the repository stays fast. Install git-lfs, then check again.</p>
        <code className="git-code">{INSTALL_HINT}</code>
        <div className="empty-actions">
          <button className="btn" onClick={loadLfs}>
            <Icon name="refresh" size={14} />
            Check again
          </button>
        </div>
      </div>
    )
  }

  if (!git.status.initialized) {
    return (
      <div className="empty">
        <Icon className="empty-art" name="database" size={30} strokeWidth={1.4} />
        <h2>Set up Git LFS for this repository</h2>
        <p>This repository doesn't use Git LFS yet. Setting it up installs the LFS hooks, so the large files you choose to track are stored efficiently.</p>
        <div className="empty-actions">
          <button className="btn btn-primary" onClick={lfsSetup}>
            <Icon name="database" size={14} />
            Set up Git LFS
          </button>
        </div>
        <code className="git-code">git lfs install --local</code>
      </div>
    )
  }

  return (
    <div className="git-screen">
      <div className="git-screen-head">
        <div>
          <h2>Git LFS</h2>
          <p>Store big files efficiently. Pick a file, then choose how to track it.</p>
        </div>
        <div className="git-screen-tools">
          <span className="chip">
            git-lfs {git.status.version} · {git.tracked.length} file{git.tracked.length === 1 ? '' : 's'} in LFS
          </span>
        </div>
      </div>

      <div className="git-split git-lfs-body">
        <div className="git-pane git-lfs-add">
          <div className="git-section-head">
            <span>Add a rule</span>
          </div>
          <div className="search git-lfs-search">
            <Icon name="search" size={14} />
            <input value={query} placeholder="Find a file or folder" aria-label="Find a file or folder" onChange={(event) => setQuery(event.target.value)} />
          </div>
          <div className="git-files scroll">
            {matches.slice(0, FILE_LIMIT).map((file) => (
              <button
                key={file}
                className={`git-file ${selected === file ? 'active' : ''}`}
                onClick={() => setSelected(file)}
                onDoubleClick={() => track(suggestPatterns(file)[0]?.pattern ?? '')}
                onContextMenu={(event) => {
                  setSelected(file)
                  menuAt(event, fileMenu(file))
                }}
                title={`${file}\nDouble-click to track just this file, right-click for every option`}
              >
                <Icon name={inLfs.has(file) ? 'database' : 'file'} size={13} />
                <span className="git-file-path">{file}</span>
                {inLfs.has(file) && <span className="git-count">LFS</span>}
              </button>
            ))}
            {matches.length > FILE_LIMIT && <div className="git-hint">{matches.length - FILE_LIMIT} more: search to find them.</div>}
            {matches.length === 0 && <div className="git-hint">{query ? 'No file matches.' : 'This repository has no files yet.'}</div>}
          </div>

          {selected && (
            <div className="git-lfs-suggest">
              <div className="git-lfs-suggest-head">
                Track <span className="mono">{selected}</span> as
              </div>
              <div className="git-lfs-chips">
                {suggestions.map((suggestion) => {
                  const already = trackedSet.has(suggestion.pattern)
                  return (
                    <button key={suggestion.pattern} className="btn btn-sm" disabled={already} onClick={() => track(suggestion.pattern)} title={already ? 'Already tracked' : suggestion.hint}>
                      <Icon name={already ? 'check' : 'plus'} size={12} />
                      {suggestion.label}
                      <span className="mono git-lfs-pattern">{suggestion.pattern}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          <form
            className="git-lfs-custom"
            onSubmit={(event) => {
              event.preventDefault()
              void track(custom.trim())
              setCustom('')
            }}
          >
            <input className="input mono" value={custom} placeholder="A pattern of your own, such as *.blend" aria-label="Custom pattern" onChange={(event) => setCustom(event.target.value)} />
            <button className="btn" disabled={!custom.trim()}>
              Track
            </button>
          </form>
        </div>

        <Resizer axis="x" sizeKey="lfsRulesW" def={340} min={220} max={640} dir={-1} />

        <div className="git-side" style={{ width: rulesW }}>
          <div className="git-section-head">
            <span>Tracked patterns</span>
            <span className="git-count">{git.rules.length}</span>
          </div>
          <div className="git-files scroll">
            {git.rules.map((rule) => (
              <div key={rule.pattern} className="git-file git-lfs-rule" onContextMenu={(event) => menuAt(event, [{ label: 'Copy pattern', icon: 'copy', run: () => copy(rule.pattern, 'pattern') }, 'divider', { label: 'Stop tracking', icon: 'trash', danger: true, run: () => untrack(rule.pattern) }])}>
                <Icon name="database" size={13} />
                <span className="git-file-path mono" title={rule.source ? `${rule.pattern} (${rule.source})` : rule.pattern}>
                  {rule.pattern}
                </span>
                <button className="icon-btn" onClick={() => untrack(rule.pattern)} title="Stop tracking this pattern">
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
            {git.rules.length === 0 && <div className="git-hint">No LFS rules yet. Pick a file on the left to add one.</div>}
          </div>
        </div>
      </div>
    </div>
  )
}
