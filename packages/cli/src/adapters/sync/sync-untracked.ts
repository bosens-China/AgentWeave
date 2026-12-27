import type { Resource, SyncChange, UntrackedItem } from '@agentweave/protocol'
import { lstat } from 'node:fs/promises'
import { actualPath, keyOf, optional } from '../files.js'
import { matchesBuiltinMcp } from '../builtin/codex-builtin-mcp.js'
import { matchBuiltinMcpRule } from '../builtin/builtin-rules.js'
import { inspectTargetInstructions } from '../instructions/inspect.js'
import { readSkills } from '../skills.js'
import { matchesSkill } from './components/sync-private-skills.js'
import type {
  NativeTarget,
  PluginEntry,
  ResourceEntry,
  SectionPlan,
} from '../types.js'

type SkillProvider = NonNullable<SectionPlan['provided']>[number]
type SkillEntry = ResourceEntry & { flat?: boolean }

async function isSymlinkPath(path: string): Promise<boolean> {
  const info = await optional(lstat, path)
  return Boolean(info?.isSymbolicLink())
}

export function collectUntrackedPlugins({
  entries,
  centralPluginIds,
  excludedPluginIds = new Set(),
  deletedPluginIds,
}: {
  entries: Array<Pick<PluginEntry, 'resource' | 'path' | 'managedBy'>>
  centralPluginIds: Set<string>
  excludedPluginIds?: Set<string>
  deletedPluginIds: Set<string>
}): UntrackedItem[] {
  const items: UntrackedItem[] = []
  for (const entry of entries) {
    const id = entry.resource.id
    const lower = id.toLowerCase()
    if (centralPluginIds.has(lower) || deletedPluginIds.has(lower)) continue
    if (entry.managedBy) continue
    items.push({
      kind: 'plugin',
      key: keyOf(entry.resource),
      id,
      name: entry.resource.name,
      path: entry.path,
      reason: excludedPluginIds.has(lower) ? 'excluded' : 'not-in-store',
    })
  }
  return items
}

export function collectUntrackedMcps({
  target,
  entries,
  centralMcpIds,
  excludedMcpIds = new Set(),
  protectedKeys,
  builtins,
  builtinPlugins,
  deletedKeys,
}: {
  target: NativeTarget
  entries: Iterable<Pick<ResourceEntry, 'path' | 'resource'>>
  centralMcpIds: Set<string>
  excludedMcpIds?: Set<string>
  protectedKeys: Set<string>
  builtins: Resource[]
  builtinPlugins: Set<string>
  deletedKeys: Set<string>
}): UntrackedItem[] {
  const items: UntrackedItem[] = []
  for (const entry of entries) {
    const id = entry.resource.id
    const key = keyOf(entry.resource)
    if (centralMcpIds.has(id) || deletedKeys.has(key)) continue
    if (
      protectedKeys.has(key) ||
      matchesBuiltinMcp(entry.resource, builtins, target.id) ||
      matchBuiltinMcpRule(entry.resource, {
        targetId: target.id,
        builtinPlugins,
      })
    ) {
      continue
    }
    items.push({
      kind: 'mcp',
      key,
      id,
      name: entry.resource.name,
      path: entry.path,
      reason: excludedMcpIds.has(id) ? 'excluded' : 'not-in-store',
    })
  }
  return items
}

export async function collectUntrackedSkills({
  target,
  snapshotEntries,
  centralSkillIds,
  excludedSkillIds = new Set(),
  splitSkillIds = new Set(),
  pluginSkills,
  affected,
  plannedDeletePaths,
}: {
  target: NativeTarget
  snapshotEntries: SkillEntry[]
  centralSkillIds: Set<string>
  excludedSkillIds?: Set<string>
  splitSkillIds?: Set<string>
  pluginSkills: SkillProvider[]
  affected: Map<string, string[]>
  plannedDeletePaths: Set<string>
}): Promise<UntrackedItem[]> {
  const items: UntrackedItem[] = []
  const seenPaths = new Set<string>()

  async function inspectEntry(
    entry: SkillEntry,
    shared: boolean,
    isPrivateShadowDir: boolean,
  ) {
    if (plannedDeletePaths.has(entry.path)) return
    const resolved = await actualPath(entry.path)
    if (seenPaths.has(resolved)) return
    const idLower = entry.resource.id.toLowerCase()
    const isSplit = splitSkillIds.has(idLower)
    if (isPrivateShadowDir) {
      if (isSplit && centralSkillIds.has(idLower)) return
    } else if (shared) {
      if (centralSkillIds.has(idLower) && !isSplit) return
    } else if (centralSkillIds.has(idLower)) {
      return
    }
    seenPaths.add(resolved)
    const shadowed = pluginSkills.find((p) =>
      matchesSkill(entry.resource, p.resource),
    )
    const isExcluded = excludedSkillIds.has(idLower) || (shared && isSplit)
    const symlinked = await isSymlinkPath(entry.path)
    items.push({
      kind: 'skill',
      key: keyOf(entry.resource),
      id: entry.resource.id,
      name: entry.resource.name,
      path: entry.path,
      reason: isExcluded
        ? 'excluded'
        : shadowed
          ? 'plugin-shadowed-skill'
          : 'not-in-store',
      shared,
      ...(symlinked && { isSymlink: true }),
      ...(shadowed && !isExcluded && { shadowedByPlugin: shadowed.plugin }),
    })
  }

  for (const entry of snapshotEntries) {
    const isShared =
      target.usesSharedSkills === true ||
      (affected.get(entry.path)?.length ?? 0) > 0
    await inspectEntry(entry, isShared, false)
  }

  if (target.privateSkills) {
    const sharedLocations = new Set<string>()
    for (const entry of snapshotEntries) {
      sharedLocations.add(await actualPath(entry.path))
    }
    const privateSnap = await readSkills(target.privateSkills, target)
    for (const entry of privateSnap.entries) {
      const resolved = await actualPath(entry.path)
      if (sharedLocations.has(resolved)) continue
      await inspectEntry(entry, false, true)
    }
  }

  return items
}

export async function collectUntrackedRuleBlocks({
  home,
  repositoryRoot,
  target,
  plannedChanges,
  activePluginIds,
}: {
  home: string
  repositoryRoot?: string
  target: NativeTarget
  plannedChanges: SyncChange[]
  activePluginIds: Set<string>
}): Promise<UntrackedItem[]> {
  if (!target.instructionsPaths?.length) return []
  const removedBlocks = new Set(
    plannedChanges
      .filter(
        (c) =>
          c.kind === 'instructions' && c.key.startsWith('instructions:plugin:'),
      )
      .map((c) => c.key.slice('instructions:plugin:'.length).toLowerCase()),
  )
  const { files } = await inspectTargetInstructions({
    home,
    repositoryRoot,
    targetIds: [target.id],
  })
  const items: UntrackedItem[] = []
  for (const file of files) {
    for (const block of file.pluginBlocks) {
      if (block.status !== 'orphaned') continue
      const lower = block.pluginName.toLowerCase()
      if (activePluginIds.has(lower) || removedBlocks.has(lower)) continue
      items.push({
        kind: 'instructions',
        key: `instructions:${block.blockId}`,
        id: block.blockId,
        name: `${block.pluginName} 规则区块`,
        path: file.path,
        reason: 'orphaned-rule-block',
      })
    }
  }
  return items
}

export function dedupeUntracked(items: UntrackedItem[]): UntrackedItem[] {
  const seen = new Set<string>()
  const result: UntrackedItem[] = []
  for (const item of items) {
    const sig = `${item.kind}\0${item.id.toLowerCase()}\0${item.path}`
    if (seen.has(sig)) continue
    seen.add(sig)
    result.push(item)
  }
  return result
}
