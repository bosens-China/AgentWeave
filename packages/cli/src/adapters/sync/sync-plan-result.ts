import type {
  Resource,
  ResourceKind,
  SkillShadowConflict,
  SyncChange,
  SyncNotice,
  UntrackedItem,
} from '@agentweave/protocol'
import { planCodexAgents } from '../plugin/codex-agents.js'
import { describeDelivery } from '../plugin/plugin-delivery.js'
import { runtimeTree } from '../plugin/plugin-runtime.js'
import { planPluginRulesFallback } from './plugin-rules-fallback.js'
import {
  collectUntrackedRuleBlocks,
  dedupeUntracked,
} from './sync-untracked.js'
import { fingerprint, keyOf, pathState, readTree } from '../files.js'
import type { openComponentLedger } from './ledger/component-ledger.js'
import type { SharedSkillsLedger } from './ledger/shared-skills-ledger.js'
import type {
  FileOperation,
  NativeTarget,
  PluginOperation,
  SectionPlan,
  SyncBaselines,
} from '../types.js'

export async function finishSyncPlan({
  home,
  repositoryRoot,
  targetId,
  target,
  ledger,
  sharedLedger,
  kinds,
  syncKinds,
  requestedPlugins,
  selective,
  selectedKeys,
  cleanShared,
  cleanDuplicates,
  preferred,
  runtimeTrees,
  activeRuntime,
  operations,
  pluginOperations,
  changes,
  untracked = [],
  notices,
  updates,
  skipped,
  warnings,
  advisoryWarnings,
  skillConflicts,
  codexAgents,
  choices,
  sharedCleanupPaths,
  sharedPaths,
  packaged,
  intactPackages,
  owners,
  provided,
  protectedPlugins,
}: {
  home: string
  repositoryRoot?: string
  targetId: string
  target: NativeTarget
  ledger: Awaited<ReturnType<typeof openComponentLedger>>
  sharedLedger: SharedSkillsLedger
  kinds: ResourceKind[]
  syncKinds: ResourceKind[]
  requestedPlugins: Resource[]
  selective: boolean
  selectedKeys: Set<string>
  cleanShared: boolean
  cleanDuplicates: boolean
  preferred: Set<string>
  runtimeTrees: Map<string, Resource>
  activeRuntime: Set<string>
  operations: FileOperation[]
  pluginOperations: PluginOperation[]
  changes: SyncChange[]
  untracked?: UntrackedItem[]
  notices: SyncNotice[]
  updates: Record<string, SyncBaselines[string] | null>
  skipped: Record<string, string>
  warnings: string[]
  advisoryWarnings: string[]
  skillConflicts: SkillShadowConflict[]
  codexAgents: Record<string, Record<string, string>>
  choices: Set<string>
  sharedCleanupPaths: string[]
  sharedPaths: Record<string, string>
  packaged: Set<string>
  intactPackages: Set<string>
  owners: Map<string, string[]>
  provided: NonNullable<SectionPlan['provided']>
  protectedPlugins: Set<string>
}) {
  for (const [root, plugin] of runtimeTrees) {
    if (!activeRuntime.has(root)) continue
    const tree = runtimeTree(plugin)
    const state = await pathState(root)
    if (state) {
      const existing = await readTree(root)
      if (
        fingerprint([existing.files, existing.modes ?? {}]) !==
        fingerprint([tree.files, tree.modes])
      )
        throw new Error('插件运行目录已变化：' + root)
    } else {
      operations.unshift({ path: root, expected: null, ...tree })
      changes.push({
        key: keyOf(plugin),
        kind: 'mcp',
        detail: 'runtime',
        name: plugin.name + ' 运行文件',
        path: root,
        action: 'add',
        contentHash: fingerprint([plugin.files, plugin.modes]),
      })
    }
  }
  const rulesFallbackPaths = syncKinds.includes('plugin')
    ? await planPluginRulesFallback({
        target,
        records: ledger.records,
        selectedKeys: selective ? selectedKeys : undefined,
        requestedPlugins,
        packaged,
        protectedPlugins,
        skipped,
        owners,
        operations,
        changes,
        warnings,
      })
    : undefined
  if (syncKinds.includes('plugin')) {
    await planCodexAgents({
      target,
      requestedPlugins,
      packaged,
      protectedPlugins,
      skipped,
      codexAgents,
      changes,
      operations,
      warnings,
    })
  }
  const ledgerWrite = ledger.operation()
  if (ledgerWrite) operations.push(ledgerWrite)
  const sharedLedgerWrite = sharedLedger.operation()
  if (sharedLedgerWrite) operations.push(sharedLedgerWrite)
  const clearPending =
    target.plugin &&
    kinds.includes('plugin') &&
    !pluginOperations.length &&
    ledger.pending.size > 0 &&
    [...ledger.pending].every(
      ([key, entry]) => ledger.records.get(key)?.hash === entry.hash,
    )
  if (clearPending) operations.push(await ledger.clearPending())
  const tracking = Boolean(ledgerWrite || sharedLedgerWrite || clearPending)
  const affectedTargets = [
    ...new Set(
      changes.length
        ? [target.name, ...changes.flatMap((c) => c.affectedTargets ?? [])]
        : [],
    ),
  ]
  const deliveries = requestedPlugins.map((p) =>
    describeDelivery(p, target, {
      packaged,
      intactPackages,
      owners,
      provided,
      protectedPlugins,
      changes,
      notices,
      skipped,
      shared: sharedPaths,
      warnings,
      rulesFallbackPaths,
    }),
  )
  const finalUntracked = [...untracked]
  if (syncKinds.includes('instructions') || syncKinds.includes('plugin')) {
    const activePluginIds = new Set<string>([
      ...packaged,
      ...requestedPlugins.map((p) => p.id.toLowerCase()),
    ])
    finalUntracked.push(
      ...(await collectUntrackedRuleBlocks({
        home,
        repositoryRoot,
        target,
        plannedChanges: changes,
        activePluginIds,
      })),
    )
  }
  const uniqueUntracked = dedupeUntracked(finalUntracked)
  const messages = [...new Set(warnings)]
  const revision = fingerprint({
    home,
    targetId,
    syncKinds,
    deliveries,
    decisions: [cleanShared, cleanDuplicates, [...preferred].sort()],
    keys: selective ? [...selectedKeys].sort() : null,
    changes,
    notices,
    updates,
    messages,
    skillConflicts,
    affectedTargets,
    operations,
    pluginOperations,
  })
  return {
    target,
    ledger,
    operations,
    pluginOperations,
    skipped,
    updates,
    output: {
      changes,
      ...(uniqueUntracked.length && { untracked: uniqueUntracked }),
      ...(deliveries.length && { deliveries }),
      ...(Object.keys(sharedPaths).length && { sharedSkills: sharedPaths }),
      ...(tracking && { tracking: true }),
      ...(choices.size && { choices: [...choices] }),
      ...(sharedCleanupPaths.length && { sharedCleanupPaths }),
      ...(skillConflicts.length && { skillConflicts }),
      notices,
      warnings: [...new Set([...messages, ...advisoryWarnings])],
      affectedTargets,
      revision,
    },
  }
}
