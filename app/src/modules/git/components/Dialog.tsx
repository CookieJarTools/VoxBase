import { useEffect, type ReactNode } from 'react'
import { Icon, type IconName } from '../../../shell/Icon'
import { useShell } from '../../../shell/store'

/** The frame of the module's own dialogs: the shell's overlay and dialog, with a title and a way out. */
export function Dialog({ icon, title, wide, onClose, children, foot }: { icon: IconName; title: ReactNode; wide?: boolean; onClose: () => void; children: ReactNode; foot?: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // A question or a menu of the shell's, opened from this dialog, is on top of it and closes first.
      const shell = useShell.getState()
      if (shell.confirmRequest || shell.promptRequest || shell.menu) return
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className={`dialog git-dialog ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <div className="dialog-head">
          <Icon name={icon} size={16} />
          <div className="dialog-title">{title}</div>
          <button className="icon-btn" onClick={onClose} title="Close">
            <Icon name="close" size={15} />
          </button>
        </div>
        {children}
        {foot && <div className="dialog-foot">{foot}</div>}
      </div>
    </div>
  )
}
