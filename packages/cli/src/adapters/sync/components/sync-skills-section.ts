import type {
  Resource,
  SkillShadowConflict,
  UntrackedItem,
} from '@agentweave/protocol'
import { keyOf } from '../../files.js'
import type { sharedConsumers } from '../../shared-paths.js'
import { planSkills, readSkills, sharedSkillWarnings } from '../../skills.js'
import type { NativeTarget, SectionPlan } from '../../types.js'
import type { Entry, openComponentLedger } from '../ledger/component-ledger.js'
import type { SharedSkillsLedger } from '../ledger/shared-skills-ledger.js'
import type { createSyncReaders } from '../sync-readers.js'
import { collectUntrackedSkills } from '../sync-untracked.js'
import {
  planPrivateSkillDuplicates,
  resolveSkillConflictProviders,
} from './sync-private-skills.js'
import {
  createSkillDeletePolicy,
  prepareSharedSkills,
} from './sync-shared-skills.js'

export async function planSkillSection({
  target,
  targets,
  targetId,
  skillRead,
  sharedRead,
  consumers,
  components,
  desired,
  ledger,
  sharedLedger,
  owners,
  preferred,
  plugins,
  sharedPaths,
  skipped,
  warnings,
  advisoryWarnings,
  provided,
  syncKinds,
  extraKinds,
  supportsNativePlugin,
  pluginReadIncomplete,
  selective,
  selectedKeys,
  cleanShared,
  cleanDuplicates,
  sharedCleanupPaths,
  skillConflicts,
  centralSkillIds,
  excludedSkillIds = new Set(),
  splitSkillIds = new Set(),
  untracked,
}: {
  target: NativeTarget
  targets: NativeTarget[]
  targetId: string
  skillRead: ReturnType<typeof createSyncReaders>['skillRead']
  sharedRead: ReturnType<typeof createSyncReaders>['sharedRead']
  consumers: ReturnType<typeof sharedConsumers>
  components: (local: Entry[], shared: Entry[]) => (entry: Entry) => boolean
  desired: Map<string, Resource>
  ledger: Awaited<ReturnType<typeof openComponentLedger>>
  sharedLedger: SharedSkillsLedger
  owners: Map<string, string[]>
  preferred: Set<string>
  plugins: Resource[]
  sharedPaths: Record<string, string>
  skipped: Record<string, string>
  warnings: string[]
  advisoryWarnings: string[]
  provided: NonNullable<SectionPlan['provided']>
  syncKinds: string[]
  extraKinds: Set<string>
  supportsNativePlugin: boolean
  pluginReadIncomplete: boolean
  selective: boolean
  selectedKeys: Set<string>
  cleanShared: boolean
  cleanDuplicates: boolean
  sharedCleanupPaths: string[]
  skillConflicts: SkillShadowConflict[]
  centralSkillIds: Set<string>
  excludedSkillIds?: Set<string>
  splitSkillIds?: Set<string>
  untracked: UntrackedItem[]
}): Promise<SectionPlan> {
  const snapshot = await skillRead()
  const shared = await sharedRead()
  warnings.push(...snapshot.warnings)
  const affected = new Map(
    await Promise.all(
      snapshot.entries.map(
        async (e) => [e.path, await consumers('skill', e.path)] as const,
      ),
    ),
  )
  const allow = components(snapshot.entries, shared)
  const sharedDesired = new Map<string, Resource>()
  const privateDesired = new Map<string, Resource>()
  for (const [id, resource] of desired) {
    if (target.usesSharedSkills && splitSkillIds.has(id.toLowerCase())) {
      if (target.privateSkills) {
        privateDesired.set(id, resource)
      } else {
        const reason = `${target.name} 未声明私有技能目录，无法将受策略分流的 Skill「${resource.name}」移出共享池，已跳过`
        warnings.push(reason)
        skipped[keyOf(resource)] = reason
      }
    } else {
      sharedDesired.set(id, resource)
    }
  }
  await prepareSharedSkills({
    desired: sharedDesired,
    entries: snapshot.entries,
    shared,
    ledger,
    owners,
    preferred,
    plugins,
    sharedPaths,
    skipped,
    warnings,
  })
  if (target.usesSharedSkills) {
    for (const [id, resource] of sharedDesired) {
      sharedLedger.markUsed(id, targetId, owners.get(keyOf(resource)))
    }
  }
  const { pluginSkills, canClean } = await resolveSkillConflictProviders({
    target,
    provided,
    syncKinds,
    supportsNativePlugin,
    pluginReadIncomplete,
    selectedKeys: selective ? selectedKeys : undefined,
    warnings,
  })
  const section = await planSkills(
    target,
    snapshot,
    sharedDesired,
    createSkillDeletePolicy({
      target,
      targets,
      allow,
      pluginSkills: canClean ? pluginSkills : null,
      sharedLedger,
      affected,
      cleanShared,
      sharedCleanupPaths,
      warnings,
    }),
    warnings,
  )
  if (privateDesired.size && target.privateSkills) {
    const privateTarget: NativeTarget = {
      ...target,
      skills: target.privateSkills,
      usesSharedSkills: false,
    }
    const privateSnapshot = await readSkills(
      target.privateSkills,
      privateTarget,
    )
    warnings.push(...privateSnapshot.warnings)
    const privateSection = await planSkills(
      privateTarget,
      privateSnapshot,
      privateDesired,
      () => false,
      warnings,
    )
    section.changes.push(...privateSection.changes)
    section.operations.push(...privateSection.operations)
    if (privateSection.aligned?.length) {
      section.aligned = [...(section.aligned ?? []), ...privateSection.aligned]
    }
    if (privateSection.skipped) {
      section.skipped = {
        ...(section.skipped ?? {}),
        ...privateSection.skipped,
      }
    }
  }
  await planPrivateSkillDuplicates({
    target,
    snapshot,
    shared,
    desired: sharedDesired,
    splitSkillIds,
    pluginSkills,
    affected,
    selective,
    cleanDuplicates: cleanDuplicates && canClean,
    section,
    warnings,
    skillConflicts,
  })
  advisoryWarnings.push(
    ...(await sharedSkillWarnings(
      target,
      targets,
      snapshot.entries,
      sharedDesired,
    )),
  )
  if (!extraKinds.has('skill')) {
    const plannedDeletes = new Set(
      section.changes.filter((c) => c.action === 'delete').map((c) => c.path),
    )
    untracked.push(
      ...(await collectUntrackedSkills({
        target,
        snapshotEntries: snapshot.entries,
        centralSkillIds,
        excludedSkillIds,
        splitSkillIds,
        pluginSkills,
        affected,
        plannedDeletePaths: plannedDeletes,
      })),
    )
  }
  return section
}
