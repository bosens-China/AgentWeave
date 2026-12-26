import { readPluginSource } from '@agentweave/core'
import type { Resource } from '@agentweave/protocol'
import {
  pluginFromFiles,
  pluginFromFilesWithSpec,
} from '../../central/plugin/plugin.js'
import type { openComponentLedger } from '../sync/ledger/component-ledger.js'
import { hasRuntimePluginDriver } from '../external/external.js'
import { fingerprint, keyOf, pathState, readTree } from '../files.js'
import { stripCodexAgentPaths } from './codex-agents.js'
import {
  pruneOrphanPluginRecords,
  reconcileNativePluginRecord,
} from './native-delivery-ledger.js'
import { convertPlugin, planPlugins, readPlugins } from './plugins.js'
import { legacyPluginHash, syncHash } from '../sync/ledger/sync-baseline.js'
import type { NativeTarget } from '../types.js'

function projectPackage(resource: Resource, target: NativeTarget) {
  try {
    const rawTree = convertPlugin(resource, target, [])
    const tree =
      target.plugin?.kind === 'codex' ? stripCodexAgentPaths(rawTree) : rawTree
    if (target.plugin?.kind === 'custom') {
      return pluginFromFilesWithSpec(tree.files, tree.modes, target.plugin.spec)
    }
    return pluginFromFiles(tree.files, tree.modes, target.plugin?.kind)
  } catch {
    // The package planner reports conversion errors. Independent components can still be delivered.
    return null
  }
}

function matchesPackage(installed: Resource, projected: Resource) {
  return syncHash(installed) === syncHash(projected)
}

function packageResource(resource: Resource, target: NativeTarget): Resource {
  if (target.plugin?.kind !== 'codex' || !resource.files) return resource
  const stripped = stripCodexAgentPaths({
    files: resource.files,
    modes: resource.modes ?? {},
  })
  return { ...resource, files: stripped.files, modes: stripped.modes }
}

export async function planNativeDelivery({
  target,
  desired,
  selective,
  deletedPluginIds,
  ledger,
  warnings,
  skipped,
}: {
  target: NativeTarget
  desired: Map<string, Resource>
  selective: boolean
  deletedPluginIds?: Set<string>
  ledger: Awaited<ReturnType<typeof openComponentLedger>>
  warnings: string[]
  skipped: Record<string, string>
  preferred?: Set<string>
  choices?: Set<string>
  readSkills?: () => Promise<{ resource: Resource }[]>
  readMcp?: () => Promise<{ resource: Resource }[]>
}) {
  const retiring = new Set<string>()
  const packaged = new Set<string>()
  const protectedPlugins = new Set<string>()
  const snapshot = await readPlugins(target)
  warnings.push(...snapshot.warnings)
  await pruneOrphanPluginRecords({ ledger, desired, snapshot, selective })

  if (hasRuntimePluginDriver(target.pluginDriver)) {
    const section = await target.pluginDriver!.planPlugins!({
      target,
      home: target.home,
      snapshot,
      desired,
      selective,
      deletedPluginIds,
      warnings,
      helpers: { pathState, fingerprint, readTree, readPluginSource },
    })
    for (const item of section.changes) {
      if (item.action === 'delete') retiring.add(item.key)
      else packaged.add(item.key.slice('plugin:'.length))
    }
    for (const item of section.aligned ?? []) packaged.add(item.id)
    return {
      section,
      snapshot,
      retiring,
      packaged,
      protectedPlugins,
      intactPackages: new Set<string>(),
    }
  }

  const candidates = [...desired.values()]
  for (const entry of snapshot.entries) {
    const key = keyOf(entry.resource)
    const pkg = packageResource(entry.resource, target)
    const hash = syncHash(pkg)
    const legacy = legacyPluginHash(pkg)
    await reconcileNativePluginRecord({
      entry,
      key,
      hash,
      legacy,
      desired,
      selective,
      deletedPluginIds,
      ledger,
    })
  }

  const projected = new Map(
    candidates.map((p) => [p.id, projectPackage(p, target)]),
  )
  for (const plugin of candidates) {
    if (
      snapshot.entries.some(
        (e) => e.resource.id === plugin.id && 'managedBy' in e && e.managedBy,
      ) ||
      snapshot.unavailable.has(plugin.id.toLowerCase())
    ) {
      protectedPlugins.add(plugin.id)
      continue
    }
    const existing = snapshot.entries.find(
      (e) => e.resource.id.toLowerCase() === plugin.id.toLowerCase(),
    )
    if (existing && 'enabled' in existing && existing.enabled === false) {
      protectedPlugins.add(plugin.id)
      desired.delete(plugin.id)
      skipped[keyOf(plugin)] = plugin.name + ' 已停用，保留当前启用设置'
      warnings.push(skipped[keyOf(plugin)])
      continue
    }
    const projectedPackage = projected.get(plugin.id)
    if (!projectedPackage) continue
    if (
      existing &&
      matchesPackage(
        packageResource(existing.resource, target),
        projectedPackage,
      )
    )
      continue
    if (existing) {
      const oldComponents = existing.resource.components ?? []
      const newComponents = projectedPackage.components ?? []
      const oldKeys = new Set(oldComponents.map(keyOf))
      const newKeys = new Set(newComponents.map(keyOf))
      const removed = oldComponents
        .filter((item) => !newKeys.has(keyOf(item)))
        .map(keyOf)
      const addedMcps = newComponents
        .filter((item) => item.kind === 'mcp' && !oldKeys.has(keyOf(item)))
        .map((item) => item.id)
      if (removed.length) {
        warnings.push(`${plugin.name} 更新将移除旧组件：${removed.join('、')}`)
      }
      if (addedMcps.length) {
        warnings.push(
          `注意：${plugin.name} 更新包含新增 MCP 服务：${addedMcps.join('、')}，请确认安全后再应用`,
        )
      }
    } else {
      const addedMcps = (projectedPackage.components ?? [])
        .filter((item) => item.kind === 'mcp')
        .map((item) => item.id)
      if (addedMcps.length) {
        warnings.push(
          `注意：${plugin.name} 包含新增 MCP 服务：${addedMcps.join('、')}，请确认安全后再应用`,
        )
      }
    }
  }

  // Deterministic one-way Add + Overwrite: central store is authoritative for non-builtin, non-account plugins.
  // Plugins absent from central store are never implicitly deleted during sync (only explicit deletedPluginIds).
  const entries = snapshot.entries.filter(
    (e) => !candidates.some((p) => p.id === e.resource.id && !desired.has(p.id)),
  )
  const section = await planPlugins(
    target,
    { ...snapshot, entries } as typeof snapshot,
    desired,
    selective,
    warnings,
    deletedPluginIds,
  )
  for (const item of section.changes) {
    if (item.action === 'delete') retiring.add(item.key)
    else packaged.add(item.key.slice('plugin:'.length))
  }
  for (const item of section.aligned ?? []) packaged.add(item.id)
  const intactPackages = new Set(
    candidates
      .filter((p) => {
        const converted = projected.get(p.id)
        return (
          packaged.has(p.id) &&
          converted &&
          matchesPackage(packageResource(p, target), converted)
        )
      })
      .map((p) => p.id),
  )
  return {
    section,
    snapshot,
    retiring,
    packaged,
    protectedPlugins,
    intactPackages,
  }
}
