import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '../../../shell/Icon'
import { baseName } from '../git/exec'
import { validateRepoName, type GitignoreKind } from '../lib/repo-create'
import { useGit } from '../store'
import { Dialog } from './Dialog'

/** Turns a folder into a repository, and optionally creates it on GitHub and pushes. */
export function NewRepoDialog() {
  const { github, owners, busy } = useGit(useShallow((s) => ({ github: s.github, owners: s.githubOwners, busy: s.busy })))
  const { closeDialog, loadOwners, githubStatus, installGithubCli, githubSignIn, pickFolder, createRepo } = useGit.getState()

  const [folder, setFolder] = useState('')
  const [name, setName] = useState('')
  const [nameEdited, setNameEdited] = useState(false)
  const [description, setDescription] = useState('')
  const [isPrivate, setIsPrivate] = useState(true)
  const [publish, setPublish] = useState(false)
  const [owner, setOwner] = useState('')
  const [addReadme, setAddReadme] = useState(true)
  const [gitignore, setGitignore] = useState<GitignoreKind>('none')
  const [installing, setInstalling] = useState(false)

  // gh is checked each time the dialog opens: you may have signed in since.
  const recheck = async () => {
    await githubStatus()
    if (!useGit.getState().github.connected) return
    setPublish(true)
    void loadOwners()
  }
  useEffect(() => void recheck(), [])

  useEffect(() => {
    if (owners && !owner) setOwner(owners.user)
  }, [owners, owner])

  const effectiveName = name || baseName(folder)
  const nameCheck = useMemo(() => validateRepoName(effectiveName), [effectiveName])
  const ownerIsOrg = !!owners && owner !== owners.user
  const canCreate = !!folder && nameCheck.ok && (!publish || (github.connected && !!owner)) && !busy

  const choose = async () => {
    const picked = await pickFolder('Choose a folder for the repository')
    if (!picked) return
    setFolder(picked)
    if (!nameEdited) setName(baseName(picked))
  }

  const create = async () => {
    if (!canCreate) return
    const done = await createRepo({ folder, name: effectiveName, description, isPrivate, publish, owner: publish ? owner : '', ownerIsOrg: publish && ownerIsOrg, addReadme, gitignore })
    if (done) closeDialog()
  }

  const summary = !folder
    ? 'Choose a folder to begin.'
    : publish
      ? `Create a ${isPrivate ? 'private' : 'public'} repository ${effectiveName} under ${owner || '…'} and push it.`
      : `Create a local repository ${effectiveName} in this folder.`

  return (
    <Dialog
      icon="plus"
      title="New repository"
      onClose={closeDialog}
      foot={
        <>
          <span className="git-dialog-summary">{busy ?? summary}</span>
          <button className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!canCreate} onClick={create}>
            {busy ? <Icon name="spinner" size={13} className="spin" /> : null}
            {publish ? 'Create and publish' : 'Create repository'}
          </button>
        </>
      }
    >
      <div className="dialog-body git-form">
        <div className="field">
          <span className="label">Folder</span>
          <div className="git-folder">
            <input className="input" value={folder} placeholder="A new folder, or an existing project" aria-label="Folder" onChange={(event) => setFolder(event.target.value)} />
            <button className="btn" onClick={choose}>
              <Icon name="folder" size={14} />
              Choose…
            </button>
          </div>
          <span className="git-field-hint">Point at an existing project to turn it into a repository, or at an empty folder.</span>
        </div>

        <div className="git-form-row">
          <label className="field">
            <span className="label">Name</span>
            <input
              className="input"
              value={effectiveName}
              placeholder="my-project"
              onChange={(event) => {
                setName(event.target.value)
                setNameEdited(true)
              }}
            />
            {effectiveName && !nameCheck.ok && <span className="git-field-error">{nameCheck.error}</span>}
          </label>
          <label className="field">
            <span className="label">Description (optional)</span>
            <input className="input" value={description} placeholder="What is it?" onChange={(event) => setDescription(event.target.value)} />
          </label>
        </div>

        <div className="git-form-row">
          <label className="git-check">
            <input type="checkbox" checked={addReadme} onChange={(event) => setAddReadme(event.target.checked)} />
            Add a README
          </label>
          <label className="field">
            <span className="label">.gitignore</span>
            <select className="input" value={gitignore} onChange={(event) => setGitignore(event.target.value as GitignoreKind)}>
              <option value="none">None</option>
              <option value="node">Node</option>
              <option value="unity">Unity</option>
            </select>
          </label>
        </div>

        <label className="git-check">
          <input type="checkbox" checked={publish} disabled={!github.connected} onChange={(event) => setPublish(event.target.checked)} />
          Create it on GitHub and push (over SSH)
        </label>

        {publish && github.connected && (
          <div className="git-form-row">
            <label className="field">
              <span className="label">Owner</span>
              <select className="input" value={owner} onChange={(event) => setOwner(event.target.value)}>
                {owners && <option value={owners.user}>{owners.user} (you)</option>}
                {owners?.orgs.map((org) => (
                  <option key={org} value={org}>
                    {org}
                  </option>
                ))}
              </select>
            </label>
            <div className="field">
              <span className="label">Visibility</span>
              <div className="segmented">
                <button className={isPrivate ? 'on' : ''} onClick={() => setIsPrivate(true)}>
                  Private
                </button>
                <button className={!isPrivate ? 'on' : ''} onClick={() => setIsPrivate(false)}>
                  Public
                </button>
              </div>
            </div>
          </div>
        )}

        {github.connected ? (
          <div className="git-connected">
            <Icon name="check" size={13} /> GitHub CLI signed in as {github.login}. Pushes go over SSH.
          </div>
        ) : (
          <div className="git-connect">
            <div className="git-connect-head">Publishing uses the GitHub CLI, so no token is needed</div>
            <p>
              {github.reason === 'no-cli'
                ? "The GitHub CLI isn't installed. It can be installed for you; then sign in and choose SSH."
                : "You aren't signed in yet. The sign-in can be opened in a terminal for you (choose SSH); then re-check."}
            </p>
            <div className="git-connect-actions">
              {github.reason === 'no-cli' ? (
                <button
                  className="btn btn-sm"
                  disabled={installing}
                  onClick={async () => {
                    setInstalling(true)
                    await installGithubCli()
                    setInstalling(false)
                  }}
                >
                  {installing ? 'Installing…' : 'Install the GitHub CLI'}
                </button>
              ) : (
                <button className="btn btn-sm" onClick={githubSignIn}>
                  Sign in to GitHub
                </button>
              )}
              <button className="btn btn-sm btn-ghost" onClick={recheck}>
                Re-check
              </button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  )
}
