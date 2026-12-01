import { useEffect } from 'react'
import { pretty } from '../../lib/format'
import { registerLinkKind, type LinkInfo } from '../../shell/links'
import type { ModuleDef, PaletteCommand } from '../../shell/modules'
import { fail, useShell } from '../../shell/store'
import { api, type Project } from './api'
import { InstallSheet } from './InstallSheet'
import { InstallsView } from './InstallsView'
import { Nav } from './Nav'
import { NewProject } from './NewProject'
import { addProject, openProject } from './projectActions'
import { ProjectsView } from './ProjectsView'
import { SettingsView } from './SettingsView'
import { useLauncher } from './store'
import { BackupsDialog, UpgradeDialog } from './Upgrade'

function View() {
  const view = useLauncher((s) => s.view)
  const loaded = useLauncher((s) => s.loaded)
  const front = useShell((s) => s.module === 'launcher')

  // The lists change outside VoxBase too: through the Voxear Launcher, voxup, or a project folder being moved.
  useEffect(() => {
    if (!front) return
    const refresh = () => void useLauncher.getState().refresh()
    const store = useLauncher.getState()
    if (store.loaded) refresh()
    else void store.init()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [front])

  return (
    <>
      {view === 'projects' && <ProjectsView />}
      {view === 'installs' && <InstallsView />}
      {view === 'settings' && <SettingsView />}
      {/* The dialogs read the lists as they open, so they wait for the first load. */}
      {loaded && (
        <>
          <NewProject />
          <InstallSheet />
          <UpgradeDialog />
          <BackupsDialog />
        </>
      )}
    </>
  )
}

function refreshAll() {
  const store = useLauncher.getState()
  void store.refresh()
  void store.loadReleases()
}

function commands(): PaletteCommand[] {
  const store = useLauncher.getState()
  const home = store.info?.userHome
  const list: PaletteCommand[] = [
    { label: 'New Voxear project', hint: 'Ctrl N', icon: 'plus', run: () => store.openNewProject() },
    { label: 'Add an existing Voxear project', icon: 'folderOpen', run: () => void addProject() },
    { label: 'Install a Voxear version', icon: 'download', run: () => store.setInstallSheet(true) },
    { label: 'Install the latest stable Voxear', icon: 'download', run: () => store.queueInstall('stable') },
    { label: 'Voxear: Projects', icon: 'grid', run: () => store.setView('projects') },
    { label: 'Voxear: Installs', icon: 'cube', run: () => store.setView('installs') },
    { label: 'Voxear: Settings', hint: 'Ctrl ,', icon: 'settings', run: () => store.setView('settings') },
    { label: 'Voxear: Refresh', hint: 'F5', icon: 'refresh', run: refreshAll }
  ]
  for (const project of store.projects) {
    list.push({ label: `Open ${project.name} in Voxear`, hint: pretty(project.path, home), icon: 'play', run: () => void openProject(project) })
  }
  for (const install of store.installs) {
    list.push({ label: `New project with Voxear ${install.version}`, icon: 'cube', run: () => store.openNewProject(install.version) })
    list.push({
      label: `Show Voxear ${install.version} in files`,
      hint: pretty(install.path, home),
      icon: 'folder',
      run: () => void api.reveal(install.path).catch(fail)
    })
  }
  return list
}

/** Ctrl+N, Ctrl+, and F5 or Ctrl+R. The views handle `/`, the arrows and Enter themselves. */
function onKey(event: KeyboardEvent): boolean {
  const store = useLauncher.getState()
  const ctrl = event.ctrlKey || event.metaKey
  const key = event.key.toLowerCase()
  if (ctrl && key === 'n') store.openNewProject()
  else if (ctrl && key === ',') store.setView('settings')
  // Refreshes the lists instead of reloading the page.
  else if (event.key === 'F5' || (ctrl && key === 'r')) refreshAll()
  else return false
  return true
}

const projectInfo = (project: Project): LinkInfo => ({ ref: `project:${project.path}`, title: project.name, hint: project.engine ? `Voxear ${project.engine}` : 'Voxear project', icon: 'cube' })

async function projects(): Promise<Project[]> {
  if (useLauncher.getState().projects.length === 0) await useLauncher.getState().refresh()
  return useLauncher.getState().projects
}

// A Voxear project is `project:<its folder>`, so an issue or a note can be linked to the game it is about.
registerLinkKind({
  kind: 'project',
  label: 'Voxear projects',
  icon: 'cube',
  describe: async (id) => {
    const project = (await projects()).find((entry) => entry.path === id)
    return project ? projectInfo(project) : null
  },
  open: async (id) => {
    await projects()
    useLauncher.getState().setView('projects')
    useLauncher.getState().setHighlight(id)
  },
  search: async (query) =>
    (await projects())
      .filter((project) => project.name.toLowerCase().includes(query.toLowerCase()))
      .slice(0, 10)
      .map(projectInfo)
})

const module: ModuleDef = {
  id: 'launcher',
  label: 'Voxear',
  icon: 'cube',
  View,
  Nav,
  commands,
  onKey
}

export default module
