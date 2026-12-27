import type {
  PruneItem,
  PruneSkippedItem,
  Resource,
} from '@agentweave/protocol'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { actualPath, keyOf, optional } from '../files.js'
import { readSkills } from '../skills.js'
import { matchesSkill } from '../sync/components/sync-private-skills.js'
import { UNIVERSAL_SKILLS_REL } from '../targets.js'
import type { NativeTarget } from '../types.js'
import type { PruneAction } from './prune-types.js'

export type SurvivingPluginSkill = {
  plugin: string
  resource: Resource
}

async function isSymlinkPath(path: string): Promise<boolean> {
  const info = await optional(lstat, path)
  return Boolean(info?.isSymbolicLink())
}

export async function planPruneTargetSkills({
  target,
  sharedRoot,
  expectedSkills,
  centralSkills,
  excludedSkillIds = new Set(),
  splitSkillIds = new Set(),
  survivingPluginSkills,
  matchesFilter,
  items,
  actions,
  warnings,
}: {
  target: NativeTarget
  sharedRoot: string
  expectedSkills: Set<string>
  centralSkills: Set<string>
  excludedSkillIds?: Set<string>
  splitSkillIds?: Set<string>
  survivingPluginSkills: SurvivingPluginSkill[]
  matchesFilter: (kind: 'skill', key: string) => boolean
  items: PruneItem[]
  actions: PruneAction[]
  warnings: string[]
}): Promise<void> {
  const seenPaths = new Set<string>()
  const sharedSnapshot = target.usesSharedSkills
    ? await readSkills(target.skills, target)
    : null
  const sharedIds = new Set(
    (sharedSnapshot?.entries ?? []).map((e) => e.resource.id.toLowerCase()),
  )
  const sharedPaths = new Set<string>()
  for (const e of sharedSnapshot?.entries ?? []) {
    sharedPaths.add(await actualPath(e.path))
  }

  const privateDir = target.usesSharedSkills
    ? target.privateSkills
    : target.skills
  if (!privateDir) return
  if ((await actualPath(privateDir)) === sharedRoot) return

  const snapshot = await readSkills(privateDir, target)
  warnings.push(...snapshot.warnings)

  for (const entry of snapshot.entries) {
    const resolved = await actualPath(entry.path)
    if (seenPaths.has(resolved) || sharedPaths.has(resolved)) continue
    seenPaths.add(resolved)
    const idLower = entry.resource.id.toLowerCase()
    const key = keyOf(entry.resource)
    const shadowed = survivingPluginSkills.find((p) =>
      matchesSkill(entry.resource, p.resource),
    )
    const isExpected = expectedSkills.has(idLower)
    const isCentral = centralSkills.has(idLower)
    const isExcluded = excludedSkillIds.has(idLower)
    const isSplit = splitSkillIds.has(idLower)

    let reason: PruneItem['reason'] | null
    if (target.usesSharedSkills) {
      if (isExcluded) {
        reason = 'excluded'
      } else if (isSplit && isCentral) {
        // Split skill intentionally lives in this allowed target's private dir.
        reason = null
      } else if (shadowed && !isCentral) {
        reason = 'plugin-shadowed-skill'
      } else if (!isCentral || sharedIds.has(idLower)) {
        reason = shadowed ? 'plugin-shadowed-skill' : 'not-in-store'
      } else {
        // Central skill exists only in private dir and has not been synced to ~/.agents/skills yet:
        // preserve until `sync` writes the shared copy so prune never deletes the only local copy.
        reason = null
      }
    } else {
      if (shadowed && !isCentral) {
        reason = 'plugin-shadowed-skill'
      } else if (isExpected) {
        reason = null
      } else if (isExcluded) {
        reason = 'excluded'
      } else {
        reason = 'not-in-store'
      }
    }
    if (!reason || !matchesFilter('skill', key)) continue

    const isSymlink = await isSymlinkPath(entry.path)
    const item: PruneItem = {
      targetId: target.id,
      targetName: target.name,
      kind: 'skill',
      key,
      id: entry.resource.id,
      name: entry.resource.name,
      path: entry.path,
      reason,
      shared: false,
      ...(isSymlink && { isSymlink: true }),
    }
    items.push(item)
    actions.push({ kind: 'skill', item, target, shared: false })
  }
}

export async function planPruneSharedSkills({
  home,
  selectedSharedConsumers,
  allowSharedPoolPrune,
  centralSkills,
  excludedSharedSkillIds = new Set(),
  allSurvivingPluginSkills,
  matchesFilter,
  items,
  skipped,
  actions,
  warnings,
}: {
  home: string
  selectedSharedConsumers: NativeTarget[]
  allowSharedPoolPrune: boolean
  centralSkills: Set<string>
  excludedSharedSkillIds?: Set<string>
  allSurvivingPluginSkills: SurvivingPluginSkill[]
  matchesFilter: (kind: 'skill', key: string) => boolean
  items: PruneItem[]
  skipped: PruneSkippedItem[]
  actions: PruneAction[]
  warnings: string[]
}): Promise<void> {
  if (!selectedSharedConsumers.length) return
  const sharedDir = join(home, UNIVERSAL_SKILLS_REL)
  const primary = selectedSharedConsumers[0]
  const snapshot = await readSkills(sharedDir, primary)
  warnings.push(...snapshot.warnings)
  const singleTarget =
    selectedSharedConsumers.length === 1 ? primary : undefined

  for (const entry of snapshot.entries) {
    const idLower = entry.resource.id.toLowerCase()
    const key = keyOf(entry.resource)
    if (centralSkills.has(idLower)) continue
    if (!matchesFilter('skill', key)) continue
    const shadowed = allSurvivingPluginSkills.find((p) =>
      matchesSkill(entry.resource, p.resource),
    )
    if (!allowSharedPoolPrune) {
      skipped.push({
        targetId: singleTarget?.id ?? 'shared',
        kind: 'skill',
        key,
        name: entry.resource.name,
        path: entry.path,
        reason: 'shared-in-use',
        message:
          '共享技能池 ~/.agents/skills/ 可能被其他平台共用；运行 agentweave prune --all 或追加 --clean-shared 可清理',
      })
      continue
    }
    const isExcluded = excludedSharedSkillIds.has(idLower)
    const isSymlink = await isSymlinkPath(entry.path)
    const item: PruneItem = {
      targetId: singleTarget?.id ?? 'shared',
      targetName: singleTarget?.name ?? '共享技能池 (~/.agents/skills)',
      kind: 'skill',
      key,
      id: entry.resource.id,
      name: entry.resource.name,
      path: entry.path,
      reason: isExcluded
        ? 'excluded'
        : shadowed
          ? 'plugin-shadowed-skill'
          : 'not-in-store',
      shared: true,
      ...(isSymlink && { isSymlink: true }),
    }
    items.push(item)
    actions.push({ kind: 'skill', item, target: singleTarget, shared: true })
  }
}
