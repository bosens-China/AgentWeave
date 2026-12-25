import type { Resource } from '@agentweave/protocol'
import { join } from 'node:path'
import type {
  ComponentRecord,
  openComponentLedger,
} from '../sync/ledger/component-ledger.js'
import { pathState } from '../files.js'

type Ledger = Awaited<ReturnType<typeof openComponentLedger>>

const MANAGED_NATIVE_MARKET_RE = /@agentweave-[a-z0-9._-]+-[a-f0-9]{24}$/

export const samePath = (a?: string, b?: string) =>
  a !== undefined &&
  b !== undefined &&
  (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

export function hasPiInstallerMarker(entry: { resource: Resource }): boolean {
  const raw = entry.resource.files?.['.agentweave-package.json']
  if (!raw) return false
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, 'base64')
        .toString('utf8')
        .replace(/^\uFEFF/u, ''),
    ) as unknown
    return (
      Boolean(parsed) &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed as { managedBy?: unknown }).managedBy === 'installer'
    )
  } catch {
    return false
  }
}

export function isPiInstallerDefaultPath(
  entry: { path: string; resource: Resource },
  piRoot: string,
): boolean {
  return samePath(
    entry.path,
    join(piRoot, 'agentweave-packages', entry.resource.id),
  )
}

export function isManagedNativeMarketEntry(entry: {
  nativeId?: unknown
}): boolean {
  return (
    'nativeId' in entry &&
    typeof entry.nativeId === 'string' &&
    MANAGED_NATIVE_MARKET_RE.test(entry.nativeId)
  )
}

export async function reconcileNativePluginRecord({
  entry,
  key,
  hash,
  legacy,
  desired,
  selective,
  deletedPluginIds,
  ledger,
}: {
  entry: { path: string; resource: Resource; nativeId?: unknown }
  key: string
  hash: string
  legacy: string
  desired: Map<string, Resource>
  selective: boolean
  deletedPluginIds?: Set<string>
  ledger: Ledger
}): Promise<{ record: ComponentRecord | undefined; staleGhost: boolean }> {
  if (
    selective &&
    !desired.has(entry.resource.id) &&
    !deletedPluginIds?.has(entry.resource.id.toLowerCase())
  ) {
    return { record: ledger.records.get(key), staleGhost: false }
  }
  const pending = ledger.pending.get(key)
  if (pending && (pending.hash === hash || pending.hash === legacy)) {
    pending.hash = hash
    ledger.records.set(key, { ...pending })
  }
  const record = ledger.records.get(key)
  if (record && record.hash === legacy) {
    record.hash = hash
  }
  if (
    record &&
    !samePath(record.path, entry.path) &&
    !(await pathState(record.path)) &&
    record.hash !== hash &&
    !isManagedNativeMarketEntry(entry)
  ) {
    ledger.records.delete(key)
    return { record: undefined, staleGhost: true }
  }
  return { record, staleGhost: false }
}

export async function pruneOrphanPluginRecords({
  ledger,
  desired,
  snapshot,
  selective,
}: {
  ledger: Ledger
  desired: Map<string, Resource>
  snapshot: {
    entries: { resource: Resource }[]
    unavailable: Set<string>
    warnings: string[]
  }
  selective: boolean
}) {
  if (selective || snapshot.warnings.length > 0) return
  const activeIds = new Set<string>()
  for (const id of desired.keys()) activeIds.add(id.toLowerCase())
  for (const entry of snapshot.entries)
    activeIds.add(entry.resource.id.toLowerCase())
  for (const id of snapshot.unavailable) activeIds.add(id.toLowerCase())
  for (const [key, record] of [...ledger.records.entries()]) {
    if (!key.startsWith('plugin:')) continue
    const id = key.slice('plugin:'.length).toLowerCase()
    if (activeIds.has(id)) continue
    if (!record.path || !(await pathState(record.path))) {
      ledger.records.delete(key)
    }
  }
}
