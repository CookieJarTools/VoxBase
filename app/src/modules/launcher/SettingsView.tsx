import { useEffect, useState } from 'react'
import { messageOf } from '../../lib/backend'
import { pretty } from '../../lib/format'
import { Icon } from '../../shell/Icon'
import { confirm, fail, toast } from '../../shell/store'
import { api, type CustomReleases, type Settings } from './api'
import { Switch } from './Bits'
import { reveal } from './projectActions'
import { useLauncher } from './store'

export function SettingsView() {
  const info = useLauncher((s) => s.info)
  const [saved, setSaved] = useState<Settings | null>(null)
  const [keys, setKeys] = useState('')
  const [location, setLocation] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    api.getSettings().then(
      (settings) => {
        setSaved(settings)
        setKeys((settings.trusted_keys ?? []).join('\n'))
        setLocation(settings.project_location ?? '')
      },
      fail
    )
  }, [])

  const next: Settings = {
    trusted_keys: keys
      .split('\n')
      .map((key) => key.trim())
      .filter(Boolean),
    project_location: location.trim() || undefined
  }
  const dirty =
    saved !== null &&
    ((saved.trusted_keys ?? []).join('\n') !== (next.trusted_keys ?? []).join('\n') ||
      (saved.project_location ?? '') !== (next.project_location ?? ''))

  const save = async () => {
    setSaving(true)
    try {
      // Keeps what this form doesn't edit, such as the custom releases and the Voxear Launcher's own channel.
      const merged = { ...(await api.getSettings()), ...next }
      await api.saveSettings(merged)
      setSaved(merged)
      toast('ok', 'Settings saved')
      const store = useLauncher.getState()
      void store.loadReleases()
      void api.info().then((info) => useLauncher.setState({ info }), () => {})
    } catch (error) {
      fail(error)
    } finally {
      setSaving(false)
    }
  }

  const browseLocation = async () => {
    const folder = await api.pickFolder('Where should new projects go?', location || info?.defaultLocation)
    if (folder) setLocation(folder)
  }

  return (
    <section className="view">
      <div className="view-header">
        <h1 className="view-title">Settings</h1>
        <button className="btn btn-primary" onClick={() => void save()} disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      <div className="view-scroll">
        <div className="settings">
          <div className="settings-section">
            <h2>Engine releases</h2>
            <ReleaseLists />
            <label className="field">
              <span className="label">Extra trusted keys</span>
              <textarea
                className="input"
                value={keys}
                placeholder="One minisign public key per line"
                onChange={(e) => setKeys(e.target.value)}
                spellCheck={false}
              />
              <span className="hint">Trusted for every release list, and for archives installed from a file.</span>
            </label>
          </div>

          <div className="settings-section">
            <h2>Projects</h2>
            <div className="field">
              <span className="label">New projects go in</span>
              <div className="input-row">
                <input
                  className="input"
                  value={location}
                  placeholder={info?.defaultLocation}
                  onChange={(e) => setLocation(e.target.value)}
                  spellCheck={false}
                />
                <button className="btn" onClick={() => void browseLocation()}>
                  Browse
                </button>
              </div>
              <span className="hint">The last folder you created a project in is remembered here.</span>
            </div>
          </div>

          <div className="settings-section">
            <h2>About</h2>
            <dl className="facts">
              <dt>Launcher core</dt>
              <dd>{info?.version}</dd>
              <span />
              <dt>Platform</dt>
              <dd>{info?.platform}</dd>
              <span />
              <dt>Voxear folder</dt>
              <dd title={info?.home}>{info ? pretty(info.home, info.userHome) : ''}</dd>
              <button className="btn btn-sm btn-ghost" onClick={() => info && void reveal(info.home)}>
                <Icon name="folder" size={14} />
                Show
              </button>
              <dt>Settings file</dt>
              <dd title={info?.settingsFile}>{info ? pretty(info.settingsFile, info.userHome) : ''}</dd>
              <span />
            </dl>
            <span className="hint">Shared with the Voxear Launcher and voxup, so all three show the same engines and projects.</span>
          </div>
        </div>
      </div>
    </section>
  )
}

/** Where engine releases come from: the official ones, always listed; nightlies; and custom releases, such as a fork's.
 * Each change saves at once. */
function ReleaseLists() {
  const installs = useLauncher((s) => s.installs)
  const home = useLauncher((s) => s.info?.userHome)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [adding, setAdding] = useState(false)
  const [address, setAddress] = useState('')
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api.getSettings().then(setSettings, fail)
  }, [])

  // Unset, nightlies show once one is installed.
  const nightlies = settings?.nightlies ?? installs.some((install) => install.channel === 'nightly')
  const lists = settings?.custom_releases ?? []

  const reload = async () => {
    setSettings(await api.getSettings())
    void useLauncher.getState().loadReleases()
  }

  const setNightlies = async (on: boolean) => {
    try {
      await api.saveSettings({ ...(await api.getSettings()), nightlies: on })
      await reload()
    } catch (error) {
      fail(error)
    }
  }

  const close = () => {
    setAdding(false)
    setAddress('')
    setKey('')
    setName('')
    setError(null)
  }

  const add = async () => {
    setBusy(true)
    setError(null)
    try {
      const added = await api.addCustomReleases(address.trim(), name.trim() || null, key.trim() || null)
      const found = added.releases === null ? 'nothing published yet' : `${added.releases} ${added.releases === 1 ? 'release' : 'releases'}`
      toast('ok', `Added ${added.name} · ${found}`)
      close()
      await reload()
    } catch (error) {
      setError(messageOf(error))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (list: CustomReleases) => {
    const ok = await confirm({
      title: `Remove ${list.name}?`,
      message: 'Its releases stop showing in the list. Engines installed from it stay.',
      confirm: 'Remove',
      danger: true
    })
    if (!ok) return
    try {
      await api.removeCustomReleases(list.name)
      await reload()
      toast('ok', `Removed ${list.name}`)
    } catch (error) {
      fail(error)
    }
  }

  const browse = async () => {
    const file = await api.pickFile('Choose a releases.toml', 'Release manifest', ['toml'])
    if (file) setAddress(file)
  }

  return (
    <>
      <button className="switch-row" style={{ margin: '-6px -10px' }} onClick={() => void setNightlies(!nightlies)} disabled={!settings}>
        <span className="text">
          Nightlies
          <small>Builds of the newest engine, made each night</small>
        </span>
        <Switch on={nightlies} />
      </button>
      <div className="field">
        <span className="label">Custom engine releases</span>
        {lists.map((list) => (
          <div key={list.name} className="input-row" style={{ alignItems: 'center' }}>
            <span className="release-version">{list.name}</span>
            <span className="hint" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={list.url}>
              {shortAddress(list.url, home)}
            </span>
            {list.key && <span className="tag">Own key</span>}
            <button className="btn btn-sm btn-ghost" onClick={() => void remove(list)}>
              Remove
            </button>
          </div>
        ))}
        {adding ? (
          <div className="field" style={{ gap: 10 }}>
            <label className="field">
              <span className="label">Address</span>
              <div className="input-row">
                <input
                  className="input"
                  value={address}
                  placeholder="owner/repo, or https://…/releases.toml"
                  onChange={(e) => setAddress(e.target.value)}
                  spellCheck={false}
                  autoFocus
                />
                <button className="btn" onClick={() => void browse()}>
                  Browse
                </button>
              </div>
            </label>
            <label className="field">
              <span className="label">Public key</span>
              <input className="input" value={key} placeholder="RW…" onChange={(e) => setKey(e.target.value)} spellCheck={false} />
            </label>
            <label className="field">
              <span className="label">Name</span>
              <input className="input" value={name} placeholder="From the address" onChange={(e) => setName(e.target.value)} spellCheck={false} />
            </label>
            {error && <span className="error-text">{error}</span>}
            <div className="input-row">
              <button className="btn btn-primary btn-sm" onClick={() => void add()} disabled={busy || !address.trim()}>
                {busy ? 'Checking…' : 'Add'}
              </button>
              <button className="btn btn-sm btn-ghost" onClick={close} disabled={busy}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div>
            <button className="btn btn-sm" onClick={() => setAdding(true)} disabled={!settings}>
              <Icon name="plus" size={14} />
              Add
            </button>
          </div>
        )}
        <span className="hint">Someone else's releases, such as a fork of the engine, listed beside the official ones.</span>
      </div>
    </>
  )
}

/** A release list's address, short: a GitHub Pages site as owner/repo, a site without its manifest's path. */
function shortAddress(url: string, home: string | undefined): string {
  const pages = url.match(/^https:\/\/([^./]+)\.github\.io\/([^/]+)\/engine\/releases\.toml$/)
  if (pages) return `${pages[1]}/${pages[2]}`
  if (url.startsWith('https://')) return url.slice('https://'.length).replace(/\/engine\/releases\.toml$/, '')
  return pretty(url, home)
}
