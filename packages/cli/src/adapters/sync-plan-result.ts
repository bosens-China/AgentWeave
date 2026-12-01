import type {
  Resource,
  ResourceKind,
  SyncChange,
  SyncNotice,
} from '@agentweave/protocol'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describeDelivery } from './plugin-delivery.js'
import { runtimeTree } from './plugin-runtime.js'
import { fingerprint, keyOf, optional, pathState, readTree } from './files.js'
import type { openComponentLedger } from './component-ledger.js'
import type {
  FileOperation,
  NativeTarget,
  PluginOperation,
  SectionPlan,
  SyncBaselines,
} from './types.js'

export async function finishSyncPlan({
  home,
  targetId,
  target,
  ledger,
  kinds,
  syncKinds,
  requestedPlugins,
  selective,
  selectedKeys,
  cleanShared,
  cleanDuplicates,
  preferred,
  removePiOverride,
  runtimeTrees,
  activeRuntime,
  operations,
  pluginOperations,
  changes,
  notices,
  updates,
  skipped,
  warnings,
  advisoryWarnings,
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
  targetId: string
  target: NativeTarget
  ledger: Awaited<ReturnType<typeof openComponentLedger>>
  kinds: ResourceKind[]
  syncKinds: ResourceKind[]
  requestedPlugins: Resource[]
  selective: boolean
  selectedKeys: Set<string>
  cleanShared: boolean
  cleanDuplicates: boolean
  preferred: Set<string>
  removePiOverride: boolean
  runtimeTrees: Map<string, Resource>
  activeRuntime: Set<string>
  operations: FileOperation[]
  pluginOperations: PluginOperation[]
  changes: SyncChange[]
  notices: SyncNotice[]
  updates: Record<string, SyncBaselines[string] | null>
  skipped: Record<string, string>
  warnings: string[]
  advisoryWarnings: string[]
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
  const ledgerWrite = ledger.operation()
  if (ledgerWrite) operations.push(ledgerWrite)
  const clearPending =
    target.plugin &&
    kinds.includes('plugin') &&
    !pluginOperations.length &&
    ledger.pending.size > 0 &&
    [...ledger.pending].every(
      ([key, entry]) => ledger.records.get(key)?.hash === entry.hash,
    )
  if (clearPending) operations.push(await ledger.clearPending())
  const tracking = Boolean(ledgerWrite || clearPending)
  let piOverridePath: string | undefined
  if (target.id === 'pi' && syncKinds.includes('instructions')) {
    const path = join(target.root, 'AGENTS.override.md')
    const bytes = await optional(readFile, path)
    if (bytes !== null) {
      piOverridePath = path
      if (removePiOverride) {
        changes.push({
          action: 'delete',
          kind: 'instructions',
          key: 'instructions:pi-override',
          name: 'Pi 自定义指令 AGENTS.override.md',
          path,
          contentHash: fingerprint(bytes.toString('base64')),
        })
        operations.push({
          path,
          expected: await pathState(path),
          beforeFingerprint: fingerprint(bytes.toString('utf8')),
        })
      } else {
        warnings.push(
          `Pi 优先读取 ${path}，分发到 AGENTS.md 的指令可能不生效。该文件默认保留，可选择删除。`,
        )
      }
    }
  }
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
    }),
  )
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
      ...(deliveries.length && { deliveries }),
      ...(Object.keys(sharedPaths).length && { sharedSkills: sharedPaths }),
      ...(tracking && { tracking: true }),
      ...(choices.size && { choices: [...choices] }),
      ...(sharedCleanupPaths.length && { sharedCleanupPaths }),
      notices,
      warnings: [...new Set([...messages, ...advisoryWarnings])],
      affectedTargets,
      ...(piOverridePath && { piOverridePath }),
      revision,
    },
  }
}
