import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { call, listen } from '../lib/backend'
import { MODULES } from '../modules'
import type { IconName } from './Icon'
import { fail, useShell, type MenuEntry, type ModuleId } from './store'

/**
 * How the modules reach into each other. Everything that can be linked has a reference, `kind:id`:
 * `issue:12`, `note:5`, `commit:/repo@1a2b3c`, `file:/path/to/file.rs:40`, `mail:88`, `project:/path`.
 * The module that owns a kind registers how to describe, open and search it; any other module can then show
 * such a thing, jump to it, or link one of its own things to it without knowing anything else about it.
 */
export interface LinkInfo {
  ref: string
  title: string
  /** Shown faintly beside the title: a status, a folder, a sender. */
  hint?: string
  icon: IconName
  /** Drawn quieter: a closed issue, a deleted branch. */
  faded?: boolean
}

export interface LinkKind {
  kind: string
  /** One of these, in words: "Issue", "Note", "Commit". */
  label: string
  icon: IconName
  /** What a reference points at now, or null when it is gone. */
  describe(id: string): Promise<LinkInfo | null>
  /** Shows it. The shell has already brought the owning module forward. */
  open(id: string): void | Promise<void>
  /** Matches for the "Link to…" picker; with no query, the most recent ones. */
  search?(query: string): Promise<LinkInfo[]>
}

/** Which module owns each kind, so its code can be loaded the first time a reference of that kind turns up. */
const OWNERS: Record<string, ModuleId> = { issue: 'issues', note: 'notes', commit: 'git', repo: 'git', branch: 'git', file: 'editor', mail: 'mail', mailto: 'mail', project: 'launcher' }

const kinds = new Map<string, LinkKind>()

export function registerLinkKind(kind: LinkKind) {
  kinds.set(kind.kind, kind)
}

export function splitRef(ref: string): [kind: string, id: string] {
  const at = ref.indexOf(':')
  return at < 0 ? [ref, ''] : [ref.slice(0, at), ref.slice(at + 1)]
}

async function kindOf(ref: string): Promise<LinkKind | undefined> {
  const [kind] = splitRef(ref)
  if (!kinds.has(kind)) {
    // The owning module registers its kinds as its code loads.
    await MODULES.find((module) => module.id === OWNERS[kind])
      ?.load()
      .catch(() => undefined)
  }
  return kinds.get(kind)
}

export async function describeRef(ref: string): Promise<LinkInfo | null> {
  const kind = await kindOf(ref)
  try {
    return (await kind?.describe(splitRef(ref)[1])) ?? null
  } catch {
    return null
  }
}

/** Brings the owning module forward and shows the thing. */
export async function openRef(ref: string) {
  const [name, id] = splitRef(ref)
  const kind = await kindOf(ref)
  if (!kind) return fail(new Error(`VoxBase doesn't know how to open ${name} links yet`))
  const owner = OWNERS[name]
  if (owner) useShell.getState().setModule(owner)
  try {
    await kind.open(id)
  } catch (error) {
    fail(error)
  }
}

/** Searches every kind that can be searched, for the "Link to…" picker. */
export async function searchRefs(query: string): Promise<{ label: string; results: LinkInfo[] }[]> {
  await Promise.all(MODULES.map((module) => module.load().catch(() => undefined)))
  const groups = await Promise.all(
    [...kinds.values()]
      .filter((kind) => kind.search)
      .map(async (kind) => ({ label: kind.label, results: await kind.search!(query).catch(() => []) }))
  )
  return groups.filter((group) => group.results.length > 0)
}

/** Something one module offers to do with another module's things: "Open in Code" for a repository. */
export interface RefAction {
  label: string
  icon: IconName
  run(id: string): void | Promise<void>
}

const actions = new Map<string, RefAction[]>()

export function registerAction(kindNames: string[], action: RefAction) {
  for (const kind of kindNames) actions.set(kind, [...(actions.get(kind) ?? []).filter((other) => other.label !== action.label), action])
}

/** Menu entries for what the other modules can do with `ref`. Add them to the thing's own menu. */
export function actionsFor(ref: string): MenuEntry[] {
  const [kind, id] = splitRef(ref)
  return (actions.get(kind) ?? []).map((action) => ({ label: action.label, icon: action.icon, run: () => void Promise.resolve(action.run(id)).catch(fail) }))
}

/** A module that can say where a piece of text, such as an issue key, turns up in its own things. */
export interface MentionSource {
  /** "Mentioned in notes", "Commits". */
  label: string
  find(text: string): Promise<LinkInfo[]>
}

const mentionSources = new Map<string, MentionSource>()

export function registerMentions(source: MentionSource) {
  mentionSources.set(source.label, source)
}

/** Where `text` is mentioned across the app, grouped by source. Empty groups are left out. */
export function useMentionsOf(text: string, refresh?: unknown): { label: string; results: LinkInfo[] }[] {
  const [groups, setGroups] = useState<{ label: string; results: LinkInfo[] }[]>([])
  useEffect(() => {
    let current = true
    void (async () => {
      await Promise.all(MODULES.map((module) => module.load().catch(() => undefined)))
      const found = await Promise.all([...mentionSources.values()].map(async (source) => ({ label: source.label, results: await source.find(text).catch(() => []) })))
      if (current) setGroups(found.filter((group) => group.results.length > 0))
    })()
    return () => {
      current = false
    }
  }, [text, refresh])
  return groups
}

export const links = {
  of: (ref: string) => call<string[]>('links.of', { of: ref }),
  add: (a: string, b: string) => call('links.add', { a, b }),
  remove: (a: string, b: string) => call('links.remove', { a, b })
}

/** What `ref` is linked to, kept current as links are added and removed anywhere in the app. */
export function useLinks(ref: string): LinkInfo[] {
  const [found, setFound] = useState<LinkInfo[]>([])
  useEffect(() => {
    let current = true
    const load = async () => {
      try {
        const refs = await links.of(ref)
        const described = await Promise.all(refs.map(async (other) => (await describeRef(other)) ?? { ref: other, title: 'No longer exists', icon: 'alert' as const, faded: true }))
        if (current) setFound(described)
      } catch (error) {
        fail(error)
      }
    }
    setFound([])
    void load()
    const stop = listen<string[]>('links-changed', (changed) => changed.includes(ref) && void load())
    return () => {
      current = false
      stop()
    }
  }, [ref])
  return found
}

interface LinkPickerState {
  /** The thing a link is being added to, while the picker is open. */
  from: string | null
  open(from: string): void
  close(): void
}

export const useLinkPicker = create<LinkPickerState>((set) => ({
  from: null,
  open: (from) => set({ from }),
  close: () => set({ from: null })
}))

/** Patterns the Markdown renderer turns into references. Modules add theirs as their data loads. */
interface MentionState {
  issueKeys: string[]
  setIssueKeys(keys: string[]): void
}

export const useMentions = create<MentionState>((set, get) => ({
  issueKeys: [],
  setIssueKeys: (keys) => {
    const sorted = [...keys].sort()
    if (sorted.join() !== get().issueKeys.join()) set({ issueKeys: sorted })
  }
}))

/** Matches an issue key such as `VOX-12` for the projects that exist, or nothing when there are none. */
export function issueKeyPattern(keys: string[]): RegExp | null {
  return keys.length ? new RegExp(`(?<![A-Za-z0-9])(?:${keys.join('|')})-[0-9]+(?![A-Za-z0-9])`, 'g') : null
}
