import './links'
import type { ModuleDef } from '../../shell/modules'
import { commands, onKey } from './commands'
import { Nav } from './Nav'
import { changeCount, useGit } from './store'
import { View } from './View'
import './git.css'

const module: ModuleDef = {
  id: 'git',
  label: 'Git',
  icon: 'branch',
  View,
  Nav,
  /** Files with uncommitted changes in the open repository. */
  useBadge: () => useGit((s) => changeCount(s.status)),
  commands,
  onKey
}

export default module
