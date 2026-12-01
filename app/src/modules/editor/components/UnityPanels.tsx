import { useState } from 'react'
import { dismissUnityBanner, makeWhiskDefault, setUpUnity, useUnity } from '../unity/unity'
import { Icon } from '../../../shell/Icon'

/** Shown above the editor in a Unity project that hasn't been set up yet. */
export function UnityBanner() {
  const state = useUnity((s) => s.state)
  const dismissed = useUnity((s) => s.dismissed)
  const [busy, setBusy] = useState(false)
  if (state.kind !== 'available' || dismissed) return null
  return (
    <div className="ed-unity-banner">
      <Icon name="sparkle" size={13} />
      <span>
        This is a Unity project. Add the editor package? Unity then writes the project files C# support reads, and the bug button debugs the Unity editor with nothing to set up.
      </span>
      <button
        className="btn btn-primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          await setUpUnity()
          setBusy(false)
        }}
      >
        {busy ? 'Setting up…' : 'Set up Unity'}
      </button>
      <button className="btn" onClick={dismissUnityBanner}>
        Not now
      </button>
    </div>
  )
}

function Row({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="ed-set-row">
      <div className="ed-set-text">
        <div className="ed-set-title">{title}</div>
        <div className="ed-set-hint">{hint}</div>
      </div>
      <div className="ed-set-control">{children}</div>
    </div>
  )
}

/** Settings › Unity. */
export function UnitySettings() {
  const state = useUnity((s) => s.state)
  if (state.kind === 'none') {
    return <p className="ed-set-note">Open a Unity project to set it up. VoxBase offers when you open one.</p>
  }
  return (
    <>
      <p className="ed-set-note">
        VoxBase adds Whisk's small package to the project (Packages/com.cookiejar.ide.whisk). It writes the .csproj and .sln files C# support reads, gets Unity
        ready when you debug, and puts Whisk in Unity's list of script editors. Commit it and your team gets it too.
      </p>
      <Row
        title="Editor package"
        hint={state.kind === 'installed' ? `Version ${state.version}. VoxBase updates it when it ships a newer one.` : 'Not in this project yet.'}
      >
        {state.kind === 'installed' ? (
          <span className="ed-set-badge ok">Installed</span>
        ) : (
          <button className="btn btn-primary" onClick={() => void setUpUnity()}>
            Set up Unity
          </button>
        )}
      </Row>
      <Row title="Script editor" hint="Makes Whisk the editor Unity opens scripts in: the package starts Whisk, not VoxBase, so Whisk has to be installed. You can change it back in Unity under Preferences › External Tools.">
        <button className="btn" disabled={state.kind !== 'installed'} onClick={() => void makeWhiskDefault()}>
          Use Whisk in Unity
        </button>
      </Row>
      <Row title="Debugging" hint="Pick “Unity Editor” at the top and press the bug button while the project is open in Unity. VoxBase switches Unity to Debug mode for the session and attaches.">
        <span className="ed-set-badge ok">Ready</span>
      </Row>
    </>
  )
}
