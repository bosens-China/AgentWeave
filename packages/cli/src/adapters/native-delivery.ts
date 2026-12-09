import type { Resource } from '@agentweave/protocol'
import { pluginFromFiles, pluginFromFilesWithSpec } from '../central/plugin.js'
import type { openComponentLedger } from './component-ledger.js'
import { hasRuntimePluginDriver } from './external.js'
import { fingerprint, keyOf, pathState, readTree } from './files.js'
import { convertPlugin, planPlugins, readPlugins } from './plugins.js'
import { syncHash } from './sync-baseline.js'
import type { NativeTarget } from './types.js'

function projectPackage(resource: Resource, target: NativeTarget) {
  try {
    const tree = convertPlugin(resource, target, [])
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

export async function planNativeDelivery({
  target,
  desired,
  selective,
  ledger,
  warnings,
  skipped,
  preferred,
  choices,
  readSkills,
  readMcp,
}: {
  target: NativeTarget
  desired: Map<string, Resource>
  selective: boolean
  ledger: Awaited<ReturnType<typeof openComponentLedger>>
  warnings: string[]
  skipped: Record<string, string>
  preferred: Set<string>
  choices: Set<string>
  readSkills: () => Promise<{ resource: Resource }[]>
  readMcp: () => Promise<{ resource: Resource }[]>
}) {
  const retiring = new Set<string>()
  const packaged = new Set<string>()
  const protectedPlugins = new Set<string>()
  const snapshot = await readPlugins(target)
  warnings.push(...snapshot.warnings)
  if (hasRuntimePluginDriver(target.pluginDriver)) {
    const section = await target.pluginDriver.planPlugins({
      target,
      home: target.home,
      snapshot,
      desired,
      selective,
      warnings,
      helpers: { pathState, fingerprint, readTree },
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
  // Only block installations that would introduce a new shadowing provider.
  const candidates = [...desired.values()]
  const keepInstalled = new Set<string>()
  for (const entry of snapshot.entries) {
    const key = keyOf(entry.resource)
    const hash = syncHash(entry.resource)
    const pending = ledger.pending.get(key)
    if (pending?.hash === hash) ledger.records.set(key, pending)
    const record = ledger.records.get(key)
    if (
      desired.has(entry.resource.id) ||
      selective ||
      ('managedBy' in entry && entry.managedBy)
    )
      continue
    if (!record || record.origin === 'reused' || record.hash !== hash) {
      keepInstalled.add(entry.resource.id)
      warnings.push(
        entry.resource.name + '：保留来源未跟踪或已修改的插件 ' + entry.path,
      )
    } else {
      retiring.add(key)
      if (record.backup) {
        desired.set(entry.resource.id, record.backup)
        warnings.push(entry.resource.name + '：恢复覆盖前的插件文件')
      }
    }
  }
  const projected = new Map(
    candidates.map((p) => [p.id, projectPackage(p, target)]),
  )
  const needs = (kind: Resource['kind']) =>
    [...projected.values()].some((p) =>
      p?.components?.some((c) => c.kind === kind),
    )
  const local = [
    ...(needs('skill') && target.id !== 'claude' ? await readSkills() : []),
    ...(needs('mcp') && target.mcp ? await readMcp() : []),
  ]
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
    if (existing && matchesPackage(existing.resource, projectedPackage))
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
    const collision = (projectedPackage.components ?? []).find((item) => {
      if (item.kind !== 'skill' && item.kind !== 'mcp') return false
      if (target.id === 'claude' && item.kind === 'skill') return false
      const clashes = (r: Resource) =>
        r.kind === item.kind &&
        (r.kind === 'skill'
          ? r.name.toLowerCase() === item.name.toLowerCase() ||
            r.id.toLowerCase() === item.id.toLowerCase()
          : r.id === item.id) &&
        ((r.kind === 'mcp' && !r.config) || syncHash(r) !== syncHash(item))
      return (
        local.some((e) => clashes(e.resource)) ||
        candidates.some(
          (other) =>
            other.id !== plugin.id &&
            projected.get(other.id)?.components?.some(clashes),
        ) ||
        snapshot.entries.some(
          (e) =>
            e.resource.id !== plugin.id &&
            (!('enabled' in e) || e.enabled !== false) &&
            e.resource.components?.some(clashes),
        )
      )
    })
    if (collision) {
      desired.delete(plugin.id)
      warnings.push(
        plugin.name +
          ' 与现有 ' +
          keyOf(collision) +
          ' 冲突，保留原有安装，分发其余可用组件',
      )
    }
  }
  const plan = () => {
    const entries = snapshot.entries.filter(
      (e) =>
        !keepInstalled.has(e.resource.id) &&
        !candidates.some((p) => p.id === e.resource.id && !desired.has(p.id)),
    )
    return planPlugins(
      target,
      { ...snapshot, entries } as typeof snapshot,
      desired,
      selective,
      warnings,
    )
  }
  let section = await plan()
  for (const change of [...section.changes]) {
    if (change.action !== 'overwrite' || retiring.has(change.key)) continue
    const old = ledger.records.get(change.key)
    if (old && old.origin !== 'reused') continue
    choices.add(change.key)
    if (preferred.has(change.key)) continue
    const reason =
      change.name + '：已安装不同版本，保留原版；可明确选择覆盖并保存旧版'
    warnings.push(reason)
    skipped[change.key] = reason
    // Pi registration writes can cover more than one plugin. Re-plan the
    // whole native section with protected items held at their current value.
    const found = snapshot.entries.find((e) => keyOf(e.resource) === change.key)
    if (found) desired.set(found.resource.id, found.resource)
    protectedPlugins.add(change.key.slice('plugin:'.length))
  }
  if (section.changes.some((c) => c.action === 'overwrite' && skipped[c.key])) {
    section = await plan()
  }
  for (const item of section.changes)
    if (item.action !== 'delete') packaged.add(item.key.slice('plugin:'.length))
  for (const item of section.aligned ?? []) packaged.add(item.id)
  const intactPackages = new Set(
    candidates
      .filter((p) => {
        const converted = projected.get(p.id)
        return packaged.has(p.id) && converted && matchesPackage(p, converted)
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
