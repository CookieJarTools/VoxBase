import { useState } from 'react'
import { shortHash } from '../lib/format'
import { useGit } from '../store'
import { Dialog } from './Dialog'

/** Edits a commit's whole message, body included. */
export function RewordDialog({ hash, message, isHead }: { hash: string; message: string; isHead: boolean }) {
  const { closeDialog, applyReword } = useGit.getState()
  const [text, setText] = useState(message)
  const changed = text.trim() !== '' && text.trim() !== message.trim()

  return (
    <Dialog
      icon="edit"
      title={
        <>
          Reword <span className="mono">{shortHash(hash)}</span>
        </>
      }
      onClose={closeDialog}
      foot={
        <>
          <div className="spacer" />
          <button className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!changed} onClick={() => applyReword(hash, text)}>
            Reword
          </button>
        </>
      }
    >
      <div className="dialog-body git-form">
        <p className="git-dialog-note">
          {isHead
            ? "Edit this commit's message. Your staged and unstaged changes are left untouched."
            : 'Editing an earlier commit replaces it, and every commit after it, with new commits. Avoid this on commits you have already pushed and shared.'}
        </p>
        <label className="field">
          <span className="label">Message</span>
          <textarea
            className="input git-message"
            autoFocus
            rows={8}
            value={text}
            spellCheck
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && changed) void applyReword(hash, text)
            }}
          />
        </label>
      </div>
    </Dialog>
  )
}
