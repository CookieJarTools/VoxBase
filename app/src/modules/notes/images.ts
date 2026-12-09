import { invoke } from '@tauri-apps/api/core'

import { inTauri } from '../../lib/backend'
import { api } from './api'

/** `![shown text](image:12)`: a picture kept with the note. */
export const IMAGE = /!\[[^\]\n]*\]\(image:(\d+)\)/g

/** Object URLs of the pictures fetched so far. A picture never changes once kept, so each is fetched once. */
const urls = new Map<number, Promise<string>>()

/** A URL the window can show the picture by. */
export function imageUrl(id: number): Promise<string> {
  let url = urls.get(id)
  if (!url) {
    url = api.image(id).then(({ mime, data }) => {
      const binary = atob(data)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
      return URL.createObjectURL(new Blob([bytes], { type: mime }))
    })
    // A failure isn't kept, so the picture is asked for again next time, after an unlock say.
    url.catch(() => urls.delete(id))
    urls.set(id, url)
  }
  return url
}

/** Lets go of every picture fetched, as the locked notes close. */
export function forgetImages() {
  for (const url of urls.values()) void url.then(URL.revokeObjectURL, () => undefined)
  urls.clear()
}

/** Fills in every `img[data-image]` under `root`. */
export function showImages(root: HTMLElement) {
  for (const img of root.querySelectorAll<HTMLImageElement>('img[data-image]')) {
    if (img.src) continue
    imageUrl(Number(img.dataset.image)).then(
      (url) => (img.src = url),
      () => img.classList.add('note-image-missing')
    )
  }
}

/**
 * The picture files among what was pasted or dropped. WebKitGTK hands over a picture copied from a web page
 * as an empty file, which is left out here; `clipboardPicture` fetches it instead.
 */
export function pictureFiles(data: DataTransfer | null): File[] {
  if (!data) return []
  const picture = (file: File | null): file is File => file !== null && file.type.startsWith('image/') && file.size > 0
  const files = [...data.items].filter((item) => item.kind === 'file').map((item) => item.getAsFile()).filter(picture)
  return files.length > 0 ? files : [...data.files].filter(picture)
}

/**
 * The picture on the system clipboard, for a paste that brought no picture with it, such as one copied from a
 * web page and pasted on Linux.
 */
export async function clipboardPicture(): Promise<File | null> {
  if (!inTauri) return null
  const found = await invoke<{ mime: string; data: string } | null>('clipboard_picture')
  if (!found) return null
  const binary = atob(found.data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return new File([bytes], `image.${found.mime.slice('image/'.length)}`, { type: found.mime })
}

function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1))
    reader.onerror = () => reject(new Error(`Couldn't read ${file.name || 'the picture'}`))
    reader.readAsDataURL(file)
  })
}

/** Keeps the pictures for a note and returns the Markdown that shows them, one after another. */
export async function keepPictures(noteId: number, files: File[]): Promise<string> {
  const shown: string[] = []
  for (const file of files) {
    const id = await api.addImage(noteId, file.type, await base64(file))
    // A pasted screenshot is called `image.png`, which says nothing; a file's own name is kept to search by.
    const name = /^image\.\w+$/i.test(file.name) ? '' : file.name.replace(/\.[^.]+$/, '').replace(/[\[\]\n]/g, ' ')
    shown.push(`![${name}](image:${id})`)
  }
  return shown.join(' ')
}

/**
 * Text pasted into a note with pictures from another note in it: the note gets its own copy of each, and the
 * text is changed to show the copies.
 */
export async function adoptPictures(noteId: number, text: string): Promise<string> {
  const ids = [...new Set([...text.matchAll(IMAGE)].map((found) => Number(found[1])))]
  if (ids.length === 0) return text
  const copies = new Map(await api.copyImages(noteId, ids))
  return text.replace(IMAGE, (whole, id: string) => (copies.has(Number(id)) ? whole.replace(`(image:${id})`, `(image:${copies.get(Number(id))})`) : whole))
}
