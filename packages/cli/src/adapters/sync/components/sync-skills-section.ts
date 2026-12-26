import type {
  Resource,
  SkillShadowConflict,
  UntrackedItem,
} from '@agentweave/protocol'
import { keyOf } from '../../files.js'
import type { sharedConsumers } from '../../shared-paths.js'
import { planSkills, sharedSkillWarnings } from '../../skills.js'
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
  await prepareSharedSkills({
    desired,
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
    for (const [id, resource] of desired) {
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
    desired,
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
  await planPrivateSkillDuplicates({
    target,
    snapshot,
    shared,
    desired,
    pluginSkills,
    affected,
    selective,
    cleanDuplicates: cleanDuplicates && canClean,
    section,
    warnings,
    skillConflicts,
  })
  advisoryWarnings.push(
    ...(await sharedSkillWarnings(target, targets, snapshot.entries, desired)),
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
        pluginSkills,
        affected,
        plannedDeletePaths: plannedDeletes,
      })),
    )
  }
  return section
}
