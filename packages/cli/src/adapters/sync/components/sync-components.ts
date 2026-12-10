import type { Resource, SyncNotice } from '@agentweave/protocol'
import { fingerprint, keyOf } from '../../files.js'
import { syncHash } from '../ledger/sync-baseline.js'
import type { ResourceEntry } from '../../types.js'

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
  notices,
  preferred,
  choices,
  owners,
}: {
  kind: 'skill' | 'mcp'
  desired: Map<string, Resource>
  plugins: Resource[]
  provided: Provider[]
  entries: Entry[]
  selectedKeys?: Set<string>
  notices: SyncNotice[]
  preferred: Set<string>
  choices: Set<string>
  owners: Map<string, string[]>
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
    const active = installed.get(id) ?? []
    if (!active.length && !fallback.length) continue
    if (selectedKeys && !standalone && !fallback.length) continue

    // Native plugin delivery already handles its own components; standalone Skills/MCP
    // are independent and never suppressed or conflicted by installed plugins.
    if (active.length) {
      continue
    }

    // Unpacking plugin components on targets without native plugins (or partial unpack):
    // If standalone skill/mcp is explicitly part of the same sync batch, standalone takes
    // precedence for that slot without blocking either side.
    if (standalone) {
      continue
    }

    const choiceKey = (p: Provider) =>
      'plugin:' + (p.pluginId ?? p.plugin) + '/' + keyOf(p.resource)
    const explicit = fallback.filter((p) => preferred.has(choiceKey(p)))
    if (explicit.length > 1) throw new Error('同一组件只能选择一个版本')
    const chosen = (explicit[0] ?? fallback[0]).resource
    const copies = entries.filter(
      (e) =>
        identity(e.resource.id) === id ||
        (kind === 'skill' && e.resource.name === chosen.name),
    )
    protectedIds.add(id)
    for (const copy of copies) protectedIds.add(identity(copy.resource.id))

    // Only flag conflict when multiple plugins in the SAME sync batch unpack
    // different versions of the same component. Existing standalone files on disk
    // are overwritten cleanly (last-write-wins between plugins and standalone Skills/MCP).
    const conflicts = fallback.some((p) => !same(p.resource, chosen))
    if (conflicts) {
      const notice: SyncNotice = {
        reason: 'pluginConflict',
        key: keyOf(chosen),
        kind,
        name: chosen.name,
        path: copies[0]?.path,
        retained: 'plugin-conflict',
        contentHash: fingerprint([
          ...fallback.map((p) => syncHash(p.resource)),
          copies.map((e) => [e.path, syncHash(e.resource)]),
        ]),
        plugins: [...new Set(fallback.map((p) => p.plugin))].sort(),
      }
      for (const p of fallback) choices.add(choiceKey(p))
      notices.push(notice)
      if (!explicit.length) continue
    }
    desired.set(chosen.id, chosen)
    owners.set(
      keyOf(chosen),
      fallback.filter((p) => same(chosen, p.resource)).map((p) => p.plugin),
    )
  }
  return {
    duplicates,
    allowUntracked: (entry: Entry) =>
      !selectedKeys && !protectedIds.has(identity(entry.resource.id)),
  }
}
