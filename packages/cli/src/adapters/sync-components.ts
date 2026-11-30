import type { Resource, SyncNotice } from '@agentweave/protocol'
import { fingerprint, keyOf } from './files.js'
import { baselineSlot, localRisk, syncHash } from './sync-baseline.js'
import type { ResourceEntry, SyncBaselines } from './types.js'

type Provider = { plugin: string; resource: Resource }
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
  affectedTargets,
  baselines,
  notices,
}: {
  kind: 'skill' | 'mcp'
  desired: Map<string, Resource>
  plugins: Resource[]
  provided: Provider[]
  entries: Entry[]
  selectedKeys?: Set<string>
  targetId: string
  affectedTargets: string[]
  baselines: SyncBaselines
  notices: SyncNotice[]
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
        group(unpack, { plugin: plugin.name, resource })
    }
  }
  const same = (a: Resource, b: Resource) => syncHash(a) === syncHash(b)
  const deletes = new Set<Entry>()
  for (const id of new Set([...installed.keys(), ...unpack.keys()])) {
    const standalone = standaloneById.get(id)
    const active = installed.get(id) ?? []
    const fallback = unpack.get(id) ?? []
    if (selectedKeys && !standalone && !fallback.length) continue
    const effective = active.length ? active : fallback
    const chosen = effective[0].resource
    const conflicts =
      (standalone && !same(standalone, chosen)) ||
      [...effective, ...fallback].some((p) => !same(p.resource, chosen))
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
    if (standalone) desired.delete(standalone.id)
    if (!active.length) {
      // On targets without an active provider the component is materialized independently.
      desired.set(chosen.id, chosen)
      if (conflicts) notices.push(notice)
      continue
    }
    const copies = entries.filter((e) => identity(e.resource.id) === id)
    if (!copies.length) notices.push(notice)
    for (const entry of copies) {
      const local = entry.physicalHash ?? syncHash(entry.resource)
      const identical = local === syncHash(chosen)
      const base = baselines[baselineSlot(targetId, kind, id, entry.path)]
      const risk = !identical
        ? localRisk(base, local, syncHash(standalone ?? chosen))
        : undefined
      const retained = !identical
        ? 'local-differs'
        : affectedTargets.length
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
      if (!conflicts && identical && !affectedTargets.length) deletes.add(entry)
    }
  }
  return (entry: Entry) =>
    deletes.has(entry) ||
    (!selectedKeys && !installed.has(identity(entry.resource.id)))
}
