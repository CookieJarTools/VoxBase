import { Icon, type IconName } from '../../shell/Icon'
import { phaseText, ProgressBar } from './Bits'
import { useLauncher, type View } from './store'

const NAV: { view: View; label: string; icon: IconName; title: string }[] = [
  { view: 'projects', label: 'Projects', icon: 'grid', title: 'Projects' },
  { view: 'installs', label: 'Installs', icon: 'cube', title: 'Installs' },
  { view: 'settings', label: 'Settings', icon: 'settings', title: 'Settings (Ctrl ,)' }
]

export function Nav() {
  const view = useLauncher((s) => s.view)
  const setView = useLauncher((s) => s.setView)
  const projects = useLauncher((s) => s.projects.length)
  const installs = useLauncher((s) => s.installs.length)
  const jobs = useLauncher((s) => s.jobs)
  const running = jobs.find((job) => job.state === 'running')
  const waiting = jobs.filter((job) => job.state === 'queued').length

  const counts: Record<View, number> = { projects, installs, settings: 0 }
  return (
    <>
      {NAV.filter((item) => item.view !== 'settings').map((item) => (
        <button key={item.view} className={`nav-item ${view === item.view ? 'active' : ''}`} onClick={() => setView(item.view)} title={item.title}>
          <Icon name={item.icon} size={16} />
          <span className="nav-label">{item.label}</span>
          <span className="nav-count">{counts[item.view] || ''}</span>
        </button>
      ))}
      {running && (
        <button className="job-mini" style={{ marginBottom: 0 }} onClick={() => setView('installs')}>
          <div className="job-mini-title">
            <span>{running.label}</span>
            <span>{waiting ? `+${waiting}` : ''}</span>
          </div>
          <ProgressBar progress={running.progress} />
          <span className="hint">{phaseText(running.progress, false).split(' · ')[0]}</span>
        </button>
      )}
      <div className="nav-foot">
        <button className={`nav-item ${view === 'settings' ? 'active' : ''}`} onClick={() => setView('settings')} title="Settings (Ctrl ,)">
          <Icon name="settings" size={16} />
          <span className="nav-label">Settings</span>
        </button>
      </div>
    </>
  )
}
