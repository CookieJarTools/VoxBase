import { useEffect } from 'react'
import { Compose } from './Compose'
import { ListPane } from './List'
import { Reader } from './Reader'
import { AccountDialog, SettingsScreen } from './Settings'
import { startMail, useMail } from './store'

export function View() {
  useEffect(startMail, [])
  const screen = useMail((s) => s.screen)
  return (
    <>
      {screen === 'settings' ? (
        <SettingsScreen />
      ) : (
        <div className="split mail-split">
          <ListPane />
          <Reader />
        </div>
      )}
      <Compose />
      <AccountDialog />
    </>
  )
}
