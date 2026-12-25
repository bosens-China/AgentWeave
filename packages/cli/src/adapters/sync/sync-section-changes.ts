import type { Resource, SyncChange, SyncNotice } from '@agentweave/protocol'
import { actualPath, fingerprint, keyOf } from '../files.js'
import {
  baselineSlot,
  legacyPluginHash,
  localRisk,
  syncHash,
} from './ledger/sync-baseline.js'
import {
  recordChanges,
  type Entry,
  type openComponentLedger,
} from './ledger/component-ledger.js'
import type { sharedConsumers } from '../shared-paths.js'
import type {
  FileOperation,
  PluginOperation,
  SectionPlan,
  SyncBaselines,
} from '../types.js'

export async function collectSectionChanges({
  section,
  kind,
  retiring,
  ledger,
  entries,
  nativeMcp,
  owners,
  skipped,
  updates,
  targetId,
  desired,
  baselines,
  notices,
  consumers,
  changes,
  operations,
  pluginOperations,
}: {
  section: SectionPlan
  kind: Resource['kind']
  retiring: Set<string>
  ledger: Awaited<ReturnType<typeof openComponentLedger>>
  entries: Entry[]
  nativeMcp: Record<string, unknown>
  owners: Map<string, string[]>
  skipped: Record<string, string>
  updates: Record<string, SyncBaselines[string] | null>
  targetId: string
  desired: Map<string, Resource>
  baselines: SyncBaselines
  notices: SyncNotice[]
  consumers: ReturnType<typeof sharedConsumers>
  changes: SyncChange[]
  operations: FileOperation[]
  pluginOperations: PluginOperation[]
}) {
  await recordChanges({
    section,
    kind,
    retiring,
    ledger,
    entries,
    nativeMcp,
    owners,
  })
  for (const { id, path, local } of section.aligned ?? []) {
    const key = kind + ':' + id
    const names = owners.get(key)
    if (names && !skipped[key] && !retiring.has(key)) {
      const old = ledger.records.get(key)
      const nextRecord = !old
        ? { origin: 'reused' as const, path, hash: local }
        : kind === 'plugin' && (old.path !== path || old.hash !== local)
          ? { ...old, path, hash: local }
          : old
      ledger.records.set(key, {
        ...nextRecord,
        owners: [...new Set([...(old?.owners ?? []), ...names])].sort(),
      })
    }
    updates[baselineSlot(targetId, kind, id, path)] = {
      local,
      central: syncHash(desired.get(id)!),
    }
  }
  for (const {
    beforeHash,
    afterHash,
    afterPath,
    ...change
  } of section.changes) {
    const id = change.key.slice(kind.length + 1)
    const slot = baselineSlot(targetId, kind, id, change.path)
    const item = desired.get(id)
    const central = item ? syncHash(item) : undefined
    const previousEntry =
      kind === 'plugin'
        ? entries.find((e) => keyOf(e.resource) === change.key)
        : undefined
    const legacyBefore = previousEntry
      ? legacyPluginHash(previousEntry.resource)
      : undefined
    const legacyCentral =
      item && kind === 'plugin' ? legacyPluginHash(item) : undefined
    const risk = localRisk(
      baselines[slot],
      beforeHash,
      central,
      legacyBefore,
      legacyCentral,
    )
    // Exact duplicates can be safely removed even without an earlier baseline.
    const duplicate = notices.find(
      (n) =>
        n.reason === 'providedByPlugin' &&
        !n.retained &&
        n.kind === kind &&
        n.path === change.path &&
        (kind === 'skill' || n.key === change.key),
    )
    if (risk && !duplicate) change.localRisk = risk
    change.physicalPath = await actualPath(change.path)
    const shared = await consumers(kind, change.path)
    if (shared.length) change.affectedTargets = shared
    change.contentHash ??= fingerprint([beforeHash, afterHash])
    if (duplicate)
      change.contentHash = fingerprint([change.contentHash, duplicate])
    changes.push(change)
    if (afterPath) updates[slot] = null
    const destination = afterPath
      ? baselineSlot(targetId, kind, id, afterPath)
      : slot
    updates[destination] =
      afterHash && central ? { local: afterHash, central } : null
  }
  operations.push(...section.operations)
  pluginOperations.push(...(section.pluginOperations ?? []))
  if (section.skipped) Object.assign(skipped, section.skipped)
}
