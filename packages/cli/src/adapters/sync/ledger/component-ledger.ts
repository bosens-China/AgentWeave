import { matchesSyncHash, syncHash } from './sync-baseline.js'
import type { Resource } from '@agentweave/protocol'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  fingerprint,
  optional,
  pathState,
  assertParents,
  object,
  keyOf,
} from '../../files.js'
import type { FileOperation, SectionPlan } from '../../types.js'

// The ledger and the detached files/config are staged in the same transaction.
export type ComponentRecord = {
  owners: string[]
  path: string
  hash: string
  origin: 'created' | 'reused' | 'replaced'
  detached?: boolean
  backup?: Resource
  nativeMcp?: Record<string, unknown>
}
export async function openComponentLedger(home: string, targetId: string) {
  const path = join(home, '.agentweave', 'distribution', targetId + '.json')
  await assertParents(home, path)
  const expected = await pathState(path)
  const raw = await optional((p) => readFile(p, 'utf8'), path)
  const records = new Map<string, ComponentRecord>(
    Object.entries(raw ? JSON.parse(raw) : {}),
  )
  const journal = path + '.pending'
  const pendingRaw = await optional((p) => readFile(p, 'utf8'), journal)
  const pending = new Map<string, ComponentRecord>(
    Object.entries(pendingRaw ? JSON.parse(pendingRaw) : {}),
  )
  const original = fingerprint(Object.fromEntries(records))
  return {
    records,
    pending,
    async clearPending(): Promise<FileOperation> {
      return { path: journal, expected: await pathState(journal) }
    },
    async checkpoint(): Promise<FileOperation> {
      const next = new Map(pending)
      for (const [key, record] of records)
        if (key.startsWith('plugin:')) next.set(key, record)
      return {
        path: journal,
        expected: await pathState(journal),
        text: JSON.stringify(Object.fromEntries(next)),
        mode: 0o600,
      }
    },
    operation(): FileOperation | undefined {
      const data = Object.fromEntries(records)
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
  local,
  affected,
  cleanShared,
  desired,
  owners,
  retiring,
  restore,
  warnings,
  sharedCleanupPaths,
}: {
  kind: Resource['kind']
  ledger: Ledger
  requestedPlugins: Resource[]
  plugins: Resource[]
  includePlugins: boolean
  selective: boolean
  local: Entry[]
  affected: Map<string, string[]>
  cleanShared: boolean
  desired: Map<string, Resource>
  owners: Map<string, string[]>
  retiring: Set<string>
  restore: Map<string, Record<string, unknown>>
  warnings: string[]
  sharedCleanupPaths: string[]
}) {
  const selectedOwners = new Set(requestedPlugins.map((p) => p.name))
  for (const [key, record] of ledger.records) {
    if (!key.startsWith(kind + ':')) continue
    const id = key.slice(kind.length + 1)
    if (desired.has(id) || owners.has(key)) continue
    const scope =
      includePlugins &&
      (!selective || record.owners.some((name) => selectedOwners.has(name)))
    if (!scope) continue
    const retained = record.owners.filter((name) => {
      if (selective && !selectedOwners.has(name)) return true
      const source = plugins.find((p) => p.name === name)
      return source?.components?.some((c) => keyOf(c) === key)
    })
    if (retained.length) {
      record.owners = retained
      continue
    }
    const current = local.find(
      (e) => e.path === record.path && keyOf(e.resource) === key,
    )
    const owned = current ? isPluginOwned(ledger, current) : false
    if (current && owned && affected.get(record.path)?.length && !cleanShared)
      sharedCleanupPaths.push(current.path)
    if (
      !current ||
      !owned ||
      (affected.get(record.path)?.length && !cleanShared)
    ) {
      warnings.push(key + '：保留已有或共享副本 ' + record.path)
      if (record.origin === 'reused') {
        record.owners = []
      }
      continue
    }
    if (record.backup) {
      desired.set(id, record.backup)
      if (record.nativeMcp) restore.set(id, record.nativeMcp)
      warnings.push(key + '：恢复覆盖前保存的版本')
    }
    retiring.add(key)
  }
}

export async function recordChanges({
  section,
  kind,
  retiring,
  ledger,
  entries,
  nativeMcp,
  owners,
}: {
  section: SectionPlan
  kind: Resource['kind']
  retiring: Set<string>
  ledger: Ledger
  entries: Entry[]
  nativeMcp: Record<string, unknown>
  owners: Map<string, string[]>
}) {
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
    const previous = entries.find(
      (e) =>
        keyOf(e.resource) === key &&
        (kind === 'plugin' || e.path === change.path),
    )
    const old = ledger.records.get(key)
    const original =
      old &&
      old.origin !== 'reused' &&
      previous &&
      (kind === 'plugin'
        ? old.hash === change.beforeHash ||
          matchesSyncHash(old.hash, previous.resource)
        : isManagedComponent(ledger, previous))
        ? old
        : undefined
    let backup =
      original?.backup ??
      (!original && previous ? previous.resource : undefined)
    if (backup && previous?.flat && !original)
      backup = {
        ...backup,
        files: {
          'SKILL.md': (await readFile(previous.path)).toString('base64'),
        },
      }

    const raw =
      original?.nativeMcp ??
      (backup && kind === 'mcp' ? nativeMcp[backup.id] : undefined)
    ledger.records.set(key, {
      owners: [...new Set([...(old?.owners ?? []), ...names])].sort(),
      path: change.afterPath ?? change.path,
      hash: change.afterHash,
      origin: backup ? 'replaced' : 'created',
      backup,
      ...(object(raw) && { nativeMcp: raw }),
    })
  }
}
