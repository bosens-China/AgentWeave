import type { Resource, SyncNotice } from '@agentweave/protocol'
import { fingerprint, keyOf } from '../../files.js'
import { baselineSlot, localRisk, syncHash } from '../ledger/sync-baseline.js'
import type { ResourceEntry, SyncBaselines } from '../../types.js'

export type Provider = { plugin: string; pluginId?: string; resource: Resource }
type Entry = Pick<ResourceEntry, 'resource' | 'path' | 'physicalHash'>

// Decide which copies may be removed before either adapter builds file/config operations.
export function planComponents({
  kind,
  desired,
  plugins,
  provided,
  entries,
  selectedKeys,
  targetId,
  affected,
  baselines,
  notices,
  preferred,
  choices,
  owners,
  managed,
  cleanDuplicates,
  readOnlyEntries,
}: {
  kind: 'skill' | 'mcp'
  desired: Map<string, Resource>
  plugins: Resource[]
  provided: Provider[]
  entries: Entry[]
  selectedKeys?: Set<string>
  targetId: string
  affected: Map<string, string[]>
  baselines: SyncBaselines
  notices: SyncNotice[]
  cleanDuplicates: boolean
  readOnlyEntries: Set<Entry>
  preferred: Set<string>
  choices: Set<string>
  owners: Map<string, string[]>
  managed: (entry: Entry, owners: string[]) => boolean
}) {
  const identity = (id: string) => (kind === 'skill' ? id.toLowerCase() : id)
  const standaloneById = new Map(
    [...desired.values()].map((r) => [identity(r.id), r]),
  )
  const installed = new Map<string, Provider[]>()
  const unpack = new Map<string, Provider[]>()
  function group(map: Map<string, Provider[]>, provider: Provider) {
    if (provider.resource.kind !== kind) return
    const id = identity(provider.resource.id)
    map.set(id, [...(map.get(id) ?? []), provider])
  }
  for (const provider of provided) group(installed, provider)
  for (const plugin of plugins) {
    for (const resource of plugin.components ?? []) {
      if (
        !selectedKeys ||
        selectedKeys.has(`${keyOf(plugin)}/${keyOf(resource)}`)
      )
        group(unpack, { plugin: plugin.name, pluginId: plugin.id, resource })
    }
  }
  const same = (a: Resource, b: Resource) => syncHash(a) === syncHash(b)
  const duplicates = new Set<Entry>()
  const protectedIds = new Set<string>()
  for (const id of new Set([...installed.keys(), ...unpack.keys()])) {
    const standalone = standaloneById.get(id)
    const fallback = unpack.get(id) ?? []
    const active = (installed.get(id) ?? []).filter(
      (p) =>
        targetId !== 'claude' ||
        kind !== 'skill' ||
        fallback.some((f) => f.plugin === p.plugin) ||
        (standalone && same(standalone, p.resource)),
    )
    if (!active.length && !fallback.length) continue
    if (selectedKeys && !standalone && !fallback.length) continue
    const effective = active.length ? active : fallback
    const choiceKey = (p: Provider) =>
      'plugin:' + (p.pluginId ?? p.plugin) + '/' + keyOf(p.resource)
    const explicit = fallback.filter((p) => preferred.has(choiceKey(p)))
    if (explicit.length > 1) throw new Error('同一组件只能选择一个版本')
    const chosen = (explicit[0] ?? effective[0]).resource
    const copies = entries.filter(
      (e) =>
        identity(e.resource.id) === id ||
        (kind === 'skill' && e.resource.name === chosen.name),
    )
    protectedIds.add(id)
    for (const copy of copies) protectedIds.add(identity(copy.resource.id))
    // Claude exposes the package skill as /plugin:skill. A standalone
    // /skill can coexist, even with different content.
    const independent =
      targetId === 'claude' &&
      kind === 'skill' &&
      active.length > 0 &&
      standalone &&
      !same(standalone, chosen)
    const conflicts =
      (!independent && standalone && !same(standalone, chosen)) ||
      effective.some((p) => !same(p.resource, chosen)) ||
      fallback.some(
        (p) =>
          !same(p.resource, chosen) &&
          !active.some((a) => a.plugin === p.plugin),
      ) ||
      (!active.length &&
        copies.some(
          (e) =>
            !same(e.resource, chosen) &&
            !managed(
              e,
              fallback.map((p) => p.plugin),
            ),
        ))
    const notice: SyncNotice = {
      reason: conflicts ? 'pluginConflict' : 'providedByPlugin',
      key: keyOf(standalone ?? chosen),
      kind,
      name: standalone?.name ?? chosen.name,
      contentHash: fingerprint([
        standalone && syncHash(standalone),
        ...effective.map((p) => syncHash(p.resource)),
        ...fallback.map((p) => syncHash(p.resource)),
      ]),
      plugins: [
        ...new Set(
          [...effective, ...(conflicts ? fallback : [])].map((p) => p.plugin),
        ),
      ].sort(),
    }
    if (standalone && !independent) desired.delete(standalone.id)
    if (!active.length) {
      // On targets without an active provider the component is materialized independently.
      if (conflicts) {
        for (const p of fallback) choices.add(choiceKey(p))
        notices.push({
          ...notice,
          path: copies[0]?.path,
          retained: 'plugin-conflict',
          contentHash: fingerprint([
            notice.contentHash,
            copies.map((e) => [e.path, syncHash(e.resource)]),
          ]),
        })
        if (!explicit.length) continue
      }
      desired.set(chosen.id, chosen)
      owners.set(
        keyOf(chosen),
        fallback.filter((p) => same(chosen, p.resource)).map((p) => p.plugin),
      )
      continue
    }
    if (independent) continue
    if (!copies.length) notices.push(notice)
    for (const entry of copies) {
      const affectedTargets = affected.get(entry.path) ?? []
      const local = entry.physicalHash ?? syncHash(entry.resource)
      const identical = local === syncHash(chosen)
      const base = baselines[baselineSlot(targetId, kind, id, entry.path)]
      const risk = !identical
        ? localRisk(base, local, syncHash(standalone ?? chosen))
        : undefined
      if (
        cleanDuplicates &&
        identical &&
        !conflicts &&
        !readOnlyEntries.has(entry)
      )
        duplicates.add(entry)
      const retained = !identical
        ? 'local-differs'
        : readOnlyEntries.has(entry) ||
            (affectedTargets.length && !duplicates.has(entry))
          ? 'shared'
          : conflicts
            ? 'plugin-conflict'
            : undefined
      notices.push({
        ...notice,
        path: entry.path,
        contentHash: fingerprint([notice.contentHash, local]),
        ...(retained && { retained }),
        ...(risk && { localRisk: risk }),
        ...(affectedTargets.length && { affectedTargets }),
      })
    }
  }
  return {
    duplicates,
    allowUntracked: (entry: Entry) =>
      !selectedKeys && !protectedIds.has(identity(entry.resource.id)),
  }
}
