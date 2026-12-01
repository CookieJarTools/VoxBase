import { useEffect, useState } from 'react'
import { Icon } from '../../../shell/Icon'
import { joinPath } from '../git/exec'
import { looksLikeGitUrl, repoNameFromUrl } from '../lib/clone-url'
import { useGit } from '../store'
import { Dialog } from './Dialog'

export function CloneDialog() {
  const busy = useGit((s) => s.busy)
  const { closeDialog, pickFolder, cloneRepo, readClipboard } = useGit.getState()
  const [url, setUrl] = useState('')
  const [dir, setDir] = useState('')
  const [name, setName] = useState('')
  const [nameEdited, setNameEdited] = useState(false)
  const [prefilled, setPrefilled] = useState(false)

  // A git URL on the clipboard is most likely the one to clone.
  useEffect(() => {
    let current = true
    void readClipboard().then((text) => {
      if (!current || !text || !looksLikeGitUrl(text)) return
      setUrl(text.trim())
      setName(repoNameFromUrl(text))
      setPrefilled(true)
    })
    return () => {
      current = false
    }
  }, [readClipboard])

  const effectiveName = name || repoNameFromUrl(url)
  const urlOk = looksLikeGitUrl(url)
  const canClone = urlOk && !!dir && !!effectiveName && !busy
  const target = dir && effectiveName ? joinPath(dir, effectiveName) : ''

  const choose = async () => {
    const folder = await pickFolder('Clone into')
    if (folder) setDir(folder)
  }

  const clone = async () => {
    if (canClone && (await cloneRepo(url.trim(), dir, effectiveName))) closeDialog()
  }

  return (
    <Dialog
      icon="download"
      title="Clone a repository"
      onClose={closeDialog}
      foot={
        <>
          <span className="git-dialog-summary mono">{busy ? busy : target ? `→ ${target}` : 'Enter a URL and choose a folder.'}</span>
          <button className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!canClone} onClick={clone}>
            {busy ? <Icon name="spinner" size={13} className="spin" /> : null}
            Clone
          </button>
        </>
      }
    >
      <div className="dialog-body git-form">
        <label className="field">
          <span className="label">Repository URL</span>
          <input
            className="input"
            autoFocus
            value={url}
            placeholder="https://github.com/owner/repo.git or git@host:owner/repo.git"
            onChange={(event) => {
              setUrl(event.target.value)
              setPrefilled(false)
              if (!nameEdited) setName(repoNameFromUrl(event.target.value))
            }}
            onKeyDown={(event) => event.key === 'Enter' && void clone()}
          />
          {prefilled ? <span className="git-field-hint">Filled in from your clipboard</span> : url && !urlOk && <span className="git-field-error">That doesn't look like a git URL.</span>}
        </label>

        <div className="field">
          <span className="label">Clone into</span>
          <div className="git-folder">
            <input className="input" value={dir} placeholder="Choose a parent folder" aria-label="Parent folder" onChange={(event) => setDir(event.target.value)} />
            <button className="btn" onClick={choose}>
              <Icon name="folder" size={14} />
              Choose…
            </button>
          </div>
        </div>

        <label className="field">
          <span className="label">Folder name</span>
          <input
            className="input"
            value={effectiveName}
            placeholder="repo"
            onChange={(event) => {
              setName(event.target.value)
              setNameEdited(true)
            }}
          />
        </label>
      </div>
    </Dialog>
  )
}
