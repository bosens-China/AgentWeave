import type { Resource, SkillShadowConflict } from '@agentweave/protocol'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { actualPath, fingerprint, keyOf, optional } from '../../files.js'
import { readPlugins } from '../../plugin/plugins.js'
import { readSkills } from '../../skills.js'
import { installedProviders } from './sync-component-plan.js'
import { syncHash } from '../ledger/sync-baseline.js'
import type { NativeTarget, ResourceEntry, SectionPlan } from '../../types.js'

type SkillEntry = ResourceEntry & { flat?: boolean }
type SkillProvider = NonNullable<SectionPlan['provided']>[number]

export async function resolveSkillConflictProviders({
  target,
  provided,
  syncKinds,
  supportsNativePlugin,
  pluginReadIncomplete,
  selectedKeys,
  warnings,
}: {
  target: NativeTarget
  provided: SkillProvider[]
  syncKinds: string[]
  supportsNativePlugin: boolean
  pluginReadIncomplete: boolean
  selectedKeys?: ReadonlySet<string>
  warnings: string[]
}) {
  const providers = [...provided]
  if (!syncKinds.includes('plugin') && supportsNativePlugin) {
    const snapshot = await readPlugins(target).catch(() => null)
    if (snapshot) {
      warnings.push(...snapshot.warnings)
      installedProviders(providers, snapshot.entries, [])
    }
    pluginReadIncomplete = !snapshot || snapshot.warnings.length > 0
  }
  if (pluginReadIncomplete) {
    warnings.push(`${target.name} 的插件信息读取不完整，已跳过散装 Skill 清理`)
  }
  const pluginSkills = providers.filter(({ plugin, resource }) => {
    if (resource.kind !== 'skill') return false
    if (!selectedKeys) return true
    const key = keyOf(resource)
    return (
      selectedKeys.has(key) ||
      selectedKeys.has('plugin:' + plugin) ||
      selectedKeys.has('plugin:' + plugin + '/' + key)
    )
  })
  return { pluginSkills, canClean: !pluginReadIncomplete }
}

export function matchesSkill(entry: Resource, provider: Resource): boolean {
  return (
    entry.id.toLowerCase() === provider.id.toLowerCase() ||
    entry.name.toLowerCase() === provider.name.toLowerCase()
  )
}

async function inspectSymlink(path: string): Promise<{
  isSymlink: boolean
  symlinkTarget?: string
}> {
  const info = await optional(lstat, path)
  if (!info?.isSymbolicLink()) return { isSymlink: false }
  const target =
    (await optional((p) => realpath(p), path)) ??
    (await optional((p) => readlink(p, 'utf8'), path)) ??
    undefined
  return { isSymlink: true, ...(target && { symlinkTarget: target }) }
}

function scheduleSkillDelete(
  dup: SkillEntry,
  section: SectionPlan,
  scheduledDeletePaths: Set<string>,
) {
  if (scheduledDeletePaths.has(dup.path)) return
  scheduledDeletePaths.add(dup.path)
  section.changes.push({
    action: 'delete',
    key: keyOf(dup.resource),
    name: dup.resource.name,
    kind: 'skill',
    beforeHash: dup.physicalHash,
    path: dup.path,
  })
  section.operations.push({
    path: dup.path,
    expected: dup.expected,
    beforeFingerprint: fingerprint({
      files: dup.resource.files,
      modes: dup.resource.modes ?? {},
    }),
    verifyTree: !dup.flat,
  })
}

function formatShadowWarning(
  conflict: SkillShadowConflict,
  canCleanPrivate: boolean,
): string {
  const contentNote = conflict.sameContent ? '内容一致' : '内容不同'
  const linkNote = conflict.isSymlink
    ? `，外部软链接${conflict.symlinkTarget ? ` → ${conflict.symlinkTarget}` : ''}`
    : ''
  const actionNote = canCleanPrivate
    ? '，默认保留；可勾选清理重复副本或传入 --clean-duplicates 移除私有目录副本'
    : '，默认保留（共享目录可能被其他平台共用，请按需手动处理）'
  return `${conflict.targetName} 的散装 Skill 目录 ${conflict.shadowedByPath} 与插件「${conflict.pluginName}」提供的 Skill「${conflict.skillName}」同名（${contentNote}${linkNote}）${actionNote}`
}

export async function planPrivateSkillDuplicates({
  target,
  snapshot,
  shared = [],
  desired,
  splitSkillIds = new Set(),
  pluginSkills,
  affected = new Map(),
  selective,
  cleanDuplicates,
  section,
  warnings,
  skillConflicts = [],
}: {
  target: NativeTarget
  snapshot: Awaited<ReturnType<typeof readSkills>>
  shared?: SkillEntry[]
  desired: Map<string, Resource>
  splitSkillIds?: ReadonlySet<string>
  pluginSkills: SkillProvider[]
  affected?: Map<string, string[]>
  selective: boolean
  cleanDuplicates: boolean
  section: SectionPlan
  warnings: string[]
  skillConflicts?: SkillShadowConflict[]
}): Promise<void> {
  const scheduledDeletePaths = new Set(
    section.changes
      .filter((change) => change.action === 'delete')
      .map((change) => change.path),
  )
  const seenConflicts = new Set<string>()

  async function recordPluginConflicts(
    entry: SkillEntry,
    canCleanPrivate: boolean,
  ): Promise<void> {
    if (!pluginSkills.length || scheduledDeletePaths.has(entry.path)) return
    const matched = pluginSkills.filter((provider) =>
      matchesSkill(entry.resource, provider.resource),
    )
    if (!matched.length) return
    const resolvedEntryPath = await actualPath(entry.path)
    const { isSymlink, symlinkTarget } = await inspectSymlink(entry.path)
    const entryHash = syncHash(entry.resource)
    for (const provider of matched) {
      if (
        provider.path &&
        resolvedEntryPath === (await actualPath(provider.path))
      )
        continue
      if (cleanDuplicates && canCleanPrivate) {
        scheduleSkillDelete(entry, section, scheduledDeletePaths)
        return
      }
      const dedupeKey = `${provider.plugin.toLowerCase()}:${provider.resource.id.toLowerCase()}:${resolvedEntryPath}`
      if (seenConflicts.has(dedupeKey)) continue
      seenConflicts.add(dedupeKey)
      const conflict: SkillShadowConflict = {
        skillId: provider.resource.id,
        skillName: provider.resource.name,
        pluginName: provider.plugin,
        targetId: target.id,
        targetName: target.name,
        shadowedByPath: entry.path,
        sameContent: entryHash === syncHash(provider.resource),
        isSymlink,
        ...(symlinkTarget && { symlinkTarget }),
      }
      skillConflicts.push(conflict)
      warnings.push(formatShadowWarning(conflict, canCleanPrivate))
    }
  }

  if (target.privateSkills) {
    const privateSnapshot = await readSkills(target.privateSkills, target)
    warnings.push(...privateSnapshot.warnings)
    const sharedSkillIds = new Set(
      [...desired.keys()].map((id) => id.toLowerCase()),
    )
    const sharedLocations = new Set<string>()
    for (const entry of snapshot.entries) {
      const id = entry.resource.id.toLowerCase()
      if (!selective) sharedSkillIds.add(id)
      if (sharedSkillIds.has(id))
        sharedLocations.add(await actualPath(entry.path))
    }
    for (const dup of privateSnapshot.entries) {
      const dupLower = dup.resource.id.toLowerCase()
      const sharedPath = join(target.skills, dup.resource.id)
      const privatePath = await actualPath(dup.path)
      const sameAsShared =
        sharedLocations.has(privatePath) ||
        privatePath === (await actualPath(sharedPath))
      if (
        !splitSkillIds.has(dupLower) &&
        sharedSkillIds.has(dupLower) &&
        !sameAsShared
      ) {
        if (cleanDuplicates) {
          scheduleSkillDelete(dup, section, scheduledDeletePaths)
        } else {
          warnings.push(
            `${target.name} 的私有目录 ${dup.path} 与共享目录 ${sharedPath} 存在同名 Skill「${dup.resource.name}」，可勾选清理重复副本`,
          )
        }
      }
      if (!sameAsShared) {
        await recordPluginConflicts(dup, !splitSkillIds.has(dupLower))
      }
    }
  }

  if (pluginSkills.length) {
    for (const entry of snapshot.entries) {
      const isSharedPool =
        target.usesSharedSkills === true ||
        (affected.get(entry.path)?.length ?? 0) > 0
      const isExplicitlyDesired = desired.has(entry.resource.id)
      await recordPluginConflicts(entry, !isSharedPool && !isExplicitlyDesired)
    }
    for (const entry of shared) {
      await recordPluginConflicts(entry, false)
    }
  }
}
