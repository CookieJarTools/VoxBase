// Project actions shared by the list, its menus and the command palette.

import { confirm, fail, toast } from '../../shell/store'
import { api, type Project } from './api'
import { useLauncher } from './store'

const store = () => useLauncher.getState()

/** Opens a project, or explains what it needs first and offers to do it. */
export async function openProject(project: Project) {
  const { status } = project
  switch (status.kind) {
    case 'ready':
      try {
        await api.openProject(project.path)
        toast('ok', `Opening ${project.name} with Voxear ${project.engine}`)
        void store().refresh()
      } catch (error) {
        fail(error)
      }
      return
    case 'engineMissing': {
      const ok = await confirm({
        title: `Install Voxear ${status.version}?`,
        message: `${project.name} is pinned to Voxear ${status.version}, which isn't installed. Install it now? You can open the project once it's done.`,
        confirm: `Install ${status.version}`
      })
      if (ok) store().queueInstall(status.version)
      return
    }
    case 'unpinned':
      store().openUpgrade(project)
      return
    case 'missing':
      toast('error', `${project.name}'s folder isn't there any more.`, { label: 'Remove from list', run: () => void removeProject(project) })
      return
    case 'unreadable':
      toast('error', status.reason)
      return
  }
}

export async function addProject() {
  const folder = await api.pickFolder('Add a Voxear project', store().info?.defaultLocation)
  if (!folder) return
  try {
    const name = await api.addProject(folder)
    await store().refresh()
    store().setView('projects')
    store().setHighlight(store().projects.find((p) => p.name === name)?.path ?? null)
    toast('ok', `Added ${name}`)
  } catch (error) {
    fail(error)
  }
}

export async function removeProject(project: Project) {
  try {
    await api.removeProject(project.path)
    await store().refresh()
    toast('ok', `Took ${project.name} off the list. Its files are untouched.`)
  } catch (error) {
    fail(error)
  }
}

export async function toggleFavourite(project: Project) {
  try {
    await api.setFavourite(project.path, !project.favourite)
    await store().refresh()
  } catch (error) {
    fail(error)
  }
}

export async function reveal(path: string) {
  try {
    await api.reveal(path)
  } catch (error) {
    fail(error)
  }
}
