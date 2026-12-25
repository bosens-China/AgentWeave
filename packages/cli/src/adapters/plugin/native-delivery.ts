import { readPluginSource } from '@agentweave/core'
import type { Resource } from '@agentweave/protocol'
import {
  pluginFromFiles,
  pluginFromFilesWithSpec,
} from '../../central/plugin/plugin.js'
import {
  restoreBackupResource,
  type openComponentLedger,
} from '../sync/ledger/component-ledger.js'
import { hasRuntimePluginDriver } from '../external/external.js'
import { fingerprint, keyOf, pathState, readTree } from '../files.js'
import { stripCodexAgentPaths } from './codex-agents.js'
import {
  hasPiInstallerMarker,
  isPiInstallerDefaultPath,
  pruneOrphanPluginRecords,
  reconcileNativePluginRecord,
  samePath,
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
  preferred,
  choices,
}: {
  target: NativeTarget
  desired: Map<string, Resource>
  selective: boolean
  deletedPluginIds?: Set<string>
  ledger: Awaited<ReturnType<typeof openComponentLedger>>
  warnings: string[]
  skipped: Record<string, string>
  preferred: Set<string>
  choices: Set<string>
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
    const installerTakeovers = new Set<string>()
    // Pi 的旧注册可能已被独立安装器替换，不能自动恢复到旧的配置路径。
    let entries: typeof snapshot.entries = []
    for (const entry of snapshot.entries) {
      if (target.id !== 'pi') {
        entries.push(entry)
        continue
      }
      const id = entry.resource.id
      const key = keyOf(entry.resource)
      const old = ledger.records.get(key)
      if (
        !old ||
        (selective &&
          !desired.has(id) &&
          !deletedPluginIds?.has(id.toLowerCase()))
      ) {
        entries.push(entry)
        continue
      }
      const current = fingerprint({
        files: entry.resource.files,
        modes: entry.resource.modes ?? {},
      })
      if (old.hash === current && samePath(old.path, entry.path)) {
        entries.push(entry)
        continue
      }
      const ghostPath =
        !samePath(old.path, entry.path) && !(await pathState(old.path))
      const takenOverByInstaller =
        !samePath(old.path, entry.path) &&
        (hasPiInstallerMarker(entry) ||
          (ghostPath && isPiInstallerDefaultPath(entry, target.root)))
      if (takenOverByInstaller) {
        ledger.records.delete(key)
        installerTakeovers.add(key)
        entries.push(entry)
        continue
      }
      choices.add(key)
      if (preferred.has(key)) {
        entries.push(entry)
        continue
      }
      skipped[key] =
        id + ' 已在 Pi 上变更，默认保留。可重新导入资源库，或明确选择覆盖。'
      warnings.push(skipped[key])
      desired.delete(id)
      protectedPlugins.add(id)
    }
    const planExternal = () =>
      target.pluginDriver!.planPlugins!({
        target,
        home: target.home,
        snapshot: { ...snapshot, entries },
        desired,
        selective,
        deletedPluginIds,
        warnings,
        helpers: { pathState, fingerprint, readTree, readPluginSource },
      })
    let section = await planExternal()
    if (target.id === 'pi') {
      const untrackedOverwrites = new Set<string>()
      for (const change of section.changes) {
        if (change.action !== 'overwrite') continue
        const old = ledger.records.get(change.key)
        if (old && old.origin !== 'reused') continue
        choices.add(change.key)
        if (preferred.has(change.key)) continue
        const reason = installerTakeovers.has(change.key)
          ? change.name +
            ' 已由独立安装器接管并安装不同版本，默认保留；可重新导入资源库，或明确选择覆盖'
          : change.name + '：已安装不同版本，保留原版；可明确选择覆盖并保存旧版'
        warnings.push(reason)
        skipped[change.key] = reason
        const pluginId = change.key.slice('plugin:'.length)
        untrackedOverwrites.add(pluginId.toLowerCase())
        desired.delete(pluginId)
        protectedPlugins.add(pluginId)
      }
      if (untrackedOverwrites.size) {
        entries = entries.filter(
          (entry) => !untrackedOverwrites.has(entry.resource.id.toLowerCase()),
        )
        section = await planExternal()
      }
    }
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
  const staleGhostKeys = new Set<string>()
  for (const entry of snapshot.entries) {
    const key = keyOf(entry.resource)
    const pkg = packageResource(entry.resource, target)
    const hash = syncHash(pkg)
    const legacy = legacyPluginHash(pkg)
    const { record, staleGhost } = await reconcileNativePluginRecord({
      entry,
      key,
      hash,
      legacy,
      desired,
      selective,
      deletedPluginIds,
      ledger,
    })
    if (staleGhost) staleGhostKeys.add(key)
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
        desired.set(
          entry.resource.id,
          restoreBackupResource(record.backup, target.plugin),
        )
        warnings.push(entry.resource.name + '：恢复覆盖前的插件文件')
      }
    }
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
      deletedPluginIds,
    )
  }
  let section = await plan()
  for (const change of [...section.changes]) {
    if (change.action !== 'overwrite' || retiring.has(change.key)) continue
    const old = ledger.records.get(change.key)
    if (old && old.origin !== 'reused' && old.hash === change.beforeHash)
      continue
    choices.add(change.key)
    if (preferred.has(change.key)) continue
    const reason = staleGhostKeys.has(change.key)
      ? change.name +
        ' 已在外部更换安装路径并安装不同版本，默认保留；可重新导入资源库，或明确选择覆盖'
      : old && old.origin !== 'reused'
        ? change.name +
          ' 已在平台上变更，默认保留。可重新导入资源库，或明确选择覆盖。'
        : change.name + '：已安装不同版本，保留原版；可明确选择覆盖并保存旧版'
    warnings.push(reason)
    skipped[change.key] = reason
    const pluginId = change.key.slice('plugin:'.length)
    keepInstalled.add(pluginId)
    desired.delete(pluginId)
    protectedPlugins.add(pluginId)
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
