import { matchesSyncHash, syncHash } from './sync-baseline.js'
import type { Resource } from '@agentweave/protocol'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  assertParents,
  fingerprint,
  keyOf,
  optional,
  pathState,
} from '../../files.js'
import type { FileOperation, SectionPlan } from '../../types.js'

// Lightweight distribution metadata ledger (zero base64 backups).
export type ComponentRecord = {
  owners: string[]
  path: string
  hash: string
  origin: 'created' | 'reused'
  detached?: boolean
}

type RawComponentRecord = Omit<ComponentRecord, 'origin'> & {
  origin?: 'created' | 'reused' | 'replaced'
  backup?: unknown
  nativeMcp?: unknown
}

function stripLegacyRecord(record: RawComponentRecord): ComponentRecord {
  const { origin, owners, path, hash, detached } = record
  return {
    owners: Array.isArray(owners) ? owners : [],
    path,
    hash,
    origin: origin === 'reused' ? 'reused' : 'created',
    ...(detached && { detached: true }),
  }
}

export async function openComponentLedger(home: string, targetId: string) {
  const path = join(home, '.agentweave', 'distribution', targetId + '.json')
  await assertParents(home, path)
  const expected = await pathState(path)
  const raw = await optional((p) => readFile(p, 'utf8'), path)
  const rawEntries = Object.entries(raw ? JSON.parse(raw) : {}) as [
    string,
    RawComponentRecord,
  ][]
  const original = fingerprint(Object.fromEntries(rawEntries))
  const records = new Map<string, ComponentRecord>(
    rawEntries.map(([key, record]) => [key, stripLegacyRecord(record)]),
  )
  const journal = path + '.pending'
  const pendingRaw = await optional((p) => readFile(p, 'utf8'), journal)
  const pending = new Map<string, ComponentRecord>(
    (
      Object.entries(pendingRaw ? JSON.parse(pendingRaw) : {}) as [
        string,
        RawComponentRecord,
      ][]
    ).map(([key, record]) => [key, stripLegacyRecord(record)]),
  )
  return {
    records,
    pending,
    async clearPending(): Promise<FileOperation> {
      return { path: journal, expected: await pathState(journal) }
    },
    async checkpoint(): Promise<FileOperation> {
      const next = new Map<string, ComponentRecord>()
      for (const [key, record] of pending)
        next.set(key, stripLegacyRecord(record))
      for (const [key, record] of records)
        if (key.startsWith('plugin:')) next.set(key, stripLegacyRecord(record))
      return {
        path: journal,
        expected: await pathState(journal),
        text: JSON.stringify(Object.fromEntries(next)),
        mode: 0o600,
      }
    },
    operation(): FileOperation | undefined {
      const data = Object.fromEntries(
        [...records].map(([key, record]) => [key, stripLegacyRecord(record)]),
      )
      if (fingerprint(data) === original) return
      return { path, expected, text: JSON.stringify(data) + '\n', mode: 0o600 }
    },
  }
}

type Ledger = Awaited<ReturnType<typeof openComponentLedger>>
export type Entry = {
  path: string
  resource: Resource
  physicalHash?: string
  flat?: boolean
}

export function isPluginOwned(
  ledger: Ledger,
  entry: Entry,
  plugins: Resource[] = [],
  owners?: string[],
) {
  const record = ledger.records.get(keyOf(entry.resource))
  return Boolean(
    record &&
    record.origin !== 'reused' &&
    record.path === entry.path &&
    (!owners ||
      record.owners.every(
        (name) =>
          owners.includes(name) || !plugins.some((p) => p.name === name),
      )),
  )
}

export function isManagedComponent(
  ledger: Ledger,
  entry: Entry,
  plugins: Resource[] = [],
  owners?: string[],
) {
  const record = ledger.records.get(keyOf(entry.resource))
  if (!isPluginOwned(ledger, entry, plugins, owners) || !record) return false
  if (entry.physicalHash) return record.hash === entry.physicalHash
  if (matchesSyncHash(record.hash, entry.resource)) {
    record.hash = syncHash(entry.resource)
    return true
  }
  return false
}

export function retireComponents({
  kind,
  ledger,
  requestedPlugins,
  plugins,
  includePlugins,
  selective,
  desired,
  owners,
  retiring,
}: {
  kind: Resource['kind']
  ledger: Ledger
  requestedPlugins: Resource[]
  plugins: Resource[]
  includePlugins: boolean
  selective: boolean
  desired: Map<string, Resource>
  owners: Map<string, string[]>
  retiring: Set<string>
}) {
  // vNext sync is strictly one-way Add + Overwrite; never implicitly delete or restore backups.
  // Only prune stale owner metadata when a central plugin no longer contains a component.
  const selectedOwners = new Set(requestedPlugins.map((p) => p.name))
  for (const [key, record] of ledger.records) {
    if (!key.startsWith(kind + ':')) continue
    const id = key.slice(kind.length + 1)
    if (desired.has(id) || owners.has(key) || retiring.has(key)) continue
    const scope =
      includePlugins &&
      (!selective || record.owners.some((name) => selectedOwners.has(name)))
    if (!scope) continue
    const retained = record.owners.filter((name) => {
      if (selective && !selectedOwners.has(name)) return true
      const source = plugins.find((p) => p.name === name)
      return source?.components?.some((c) => keyOf(c) === key)
    })
    if (retained.length !== record.owners.length) {
      record.owners = retained
    }
  }
}

export async function recordChanges({
  section,
  kind,
  retiring,
  ledger,
  owners,
}: {
  section: SectionPlan
  kind: Resource['kind']
  retiring: Set<string>
  ledger: Ledger
  entries?: Entry[]
  nativeMcp?: Record<string, unknown>
  owners: Map<string, string[]>
}) {
  for (const key of retiring) {
    if (!section.changes.some((change) => change.key === key)) {
      ledger.records.delete(key)
    }
  }
  for (const change of section.changes) {
    const key = change.key
    if (retiring.has(key) || change.action === 'delete') {
      ledger.records.delete(key)
      continue
    }
    const names = owners.get(key)
    if (!names) {
      if (kind === 'skill' || kind === 'mcp') ledger.records.delete(key)
      continue
    }
    if (!change.afterHash) continue
    const old = ledger.records.get(key)
    ledger.records.set(key, {
      owners: [...new Set([...(old?.owners ?? []), ...names])].sort(),
      path: change.afterPath ?? change.path,
      hash: change.afterHash,
      origin: 'created',
    })
  }
}
