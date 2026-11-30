import type { Resource, SyncChange, SyncPlan } from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { errorMessage } from '../errors.js'
import { sameContent } from '../central/resource.js'
import type {
  FileOperation,
  NativeTarget,
  PluginOperation,
  SectionPlan,
  SyncOptions,
} from './types.js'
import {
  actualPath,
  applyFileOperations,
  fingerprint,
  keyOf,
  object,
  underSyncLock,
  validResourceId,
} from './files.js'
import { planInstructions, readInstructions } from './instructions.js'
import { planMcp, readMcp } from './mcp.js'
import { applyPluginOperations, planPlugins, readPlugins } from './plugins.js'
import { planSkills, readSkills } from './skills.js'
import { resolveTargets, targetFor } from './targets.js'

async function affectedConsumers(
  targets: NativeTarget[],
  target: NativeTarget,
  changes: SyncChange[],
) {
  const affected = new Set(changes.length ? [target.name] : [])
  const byPath = new Map<string, string>()
  async function canonical(path: string) {
    const cached = byPath.get(path)
    if (cached) return cached
    const location = await actualPath(path)
    byPath.set(path, location)
    return location
  }
  const locations = new Map<string, 'skill' | 'instructions'>()
  for (const { kind, path } of changes) {
    if (kind === 'skill') locations.set(target.skills, kind)
    if (kind === 'instructions') locations.set(path, kind)
  }
  for (const [path, kind] of locations) {
    const changed = await canonical(path)
    for (const other of targets.filter((item) => item.detected)) {
      const otherLocations =
        kind === 'skill'
          ? [other.skills, ...other.sharedSkills]
          : (other.instructionsPaths ?? [])
      for (const location of otherLocations) {
        if ((await canonical(location)) === changed) affected.add(other.name)
      }
    }
  }
  return [...affected]
}

async function buildSyncPlan({
  home = homedir(),
  targetId,
  kinds,
  keys,
  resources,
}: SyncOptions) {
  home = resolve(home)
  const targets = await resolveTargets({ home })
  const target = targetFor(targets, targetId)
  if (
    !Array.isArray(kinds) ||
    !kinds.length ||
    kinds.some((kind) => !target.kinds.includes(kind))
  ) {
    throw new Error(`${target.name} 无法同步所选的资源类型`)
  }
  if (!Array.isArray(resources)) throw new Error('中央仓库资源列表无效')
  if (
    keys !== undefined &&
    (!Array.isArray(keys) || keys.some((key) => typeof key !== 'string'))
  ) {
    throw new Error('同步的资源列表无效')
  }
  const selectedKeys = new Set(keys)
  const selective = keys !== undefined
  const candidates = new Map(
    resources.map((resource) => [keyOf(resource), resource]),
  )
  for (const resource of resources) {
    if (resource.kind !== 'plugin') continue
    for (const component of resource.components ?? [])
      candidates.set(`${keyOf(resource)}/${keyOf(component)}`, component)
  }
  if (selective && [...selectedKeys].some((key) => !candidates.has(key))) {
    throw new Error('所选资源已变化，请刷新后重试')
  }
  const syncKinds = [...new Set(kinds)].sort()
  const changes: SyncChange[] = []
  const warnings: string[] = []
  const skipped: Record<string, string> = {}
  const operations: FileOperation[] = []
  const pluginOperations: PluginOperation[] = []
  const selectedResources = selective
    ? [...selectedKeys]
        .map((key) => candidates.get(key))
        .filter((resource) => resource !== undefined)
    : resources
  if (
    selective &&
    selectedResources.some((resource) => !syncKinds.includes(resource.kind))
  ) {
    throw new Error('所选资源与本次同步类型不一致')
  }
  const bundled = new Map<string, Resource[]>()
  if (
    target.plugin &&
    !syncKinds.includes('plugin') &&
    syncKinds.some((kind) => kind === 'skill' || kind === 'mcp')
  ) {
    try {
      const snapshot = await readPlugins(target)
      warnings.push(...snapshot.warnings)
      for (const entry of snapshot.entries) {
        if ('enabled' in entry && entry.enabled === false) continue
        for (const component of entry.resource.components ?? []) {
          const key = keyOf(component)
          bundled.set(key, [...(bundled.get(key) ?? []), component])
        }
      }
    } catch (error) {
      warnings.push(
        `无法核对 ${target.name} 的插件组件，本次按独立资源处理：${errorMessage(error)}`,
      )
    }
  }
  for (const kind of [...syncKinds].sort(
    (a, b) => Number(b === 'plugin') - Number(a === 'plugin'),
  )) {
    const desired = new Map<string, Resource>()
    for (const resource of selectedResources) {
      if (!object(resource) || resource.kind !== kind) continue
      if (!validResourceId(resource.id)) {
        const reason = `「${resource.name}」的资源标识无效，跳过分发：${resource.id}`
        warnings.push(reason)
        skipped[keyOf(resource)] = reason
        continue
      }
      if (desired.has(resource.id))
        throw new Error(`中央仓库中存在重复资源：${keyOf(resource)}`)
      desired.set(resource.id, resource)
    }
    if (!selective && (kind === 'skill' || kind === 'mcp')) {
      for (const plugin of resources.filter((r) => r.kind === 'plugin')) {
        for (const component of plugin.components ?? []) {
          if (component.kind !== kind) continue
          const existing = desired.get(component.id)
          if (existing && !sameContent(existing, component))
            throw new Error(
              `插件 ${plugin.name} 和另一份 ${component.name} 内容不同，请选择单项分发要保留的版本。`,
            )
          desired.set(component.id, component)
        }
      }
    }
    for (const [id, item] of desired) {
      if (bundled.get(keyOf(item))?.some((c) => sameContent(c, item)))
        desired.delete(id)
    }
    let section: SectionPlan
    if (kind === 'skill') {
      const snapshot = await readSkills(target.skills, target)
      warnings.push(...snapshot.warnings)
      section = await planSkills(target, snapshot, desired, selective, warnings)
      if (target.sharedSkills.length) {
        warnings.push(
          `${target.name} 还会读取共享的 Skills。本次同步对齐 ${target.skills}，共享位置为 ${target.sharedSkills.join('、')}`,
        )
      }
    } else if (kind === 'mcp') {
      const snapshot = await readMcp(target)
      warnings.push(...snapshot.warnings)
      section = planMcp(target, snapshot, desired, selective, warnings)
    } else if (kind === 'instructions') {
      section = planInstructions(
        target,
        await readInstructions(target),
        desired,
        selective,
        warnings,
      )
    } else {
      const snapshot = await readPlugins(target)
      warnings.push(...snapshot.warnings)
      section = await planPlugins(
        target,
        snapshot,
        desired,
        selective,
        warnings,
      )
      for (const component of section.provided ?? []) {
        const key = keyOf(component)
        bundled.set(key, [...(bundled.get(key) ?? []), component])
      }
    }
    changes.push(...section.changes)
    operations.push(...section.operations)
    pluginOperations.push(...(section.pluginOperations ?? []))
    if (section.skipped) Object.assign(skipped, section.skipped)
  }
  const affectedTargets = await affectedConsumers(targets, target, changes)
  const messages = [...new Set(warnings)]
  const revision = fingerprint({
    home,
    targetId,
    syncKinds,
    keys: selective ? [...selectedKeys].sort() : null,
    changes,
    messages,
    affectedTargets,
    operations,
    pluginOperations,
  })
  return {
    target,
    operations,
    pluginOperations,
    skipped,
    output: { changes, warnings: messages, affectedTargets, revision },
  }
}

export async function inspectSyncPlan(
  options: SyncOptions,
): Promise<{ plan: SyncPlan; skipped: Record<string, string> }> {
  const built = await buildSyncPlan(options)
  return { plan: built.output, skipped: built.skipped }
}

export async function previewSync(options: SyncOptions): Promise<SyncPlan> {
  return (await buildSyncPlan(options)).output
}

export async function applySync({
  revision,
  ...options
}: SyncOptions & { revision: string }): Promise<SyncPlan> {
  const home = resolve(options.home ?? homedir())
  if (typeof revision !== 'string' || !revision)
    throw new Error('请先预览并确认本次同步')
  return underSyncLock(home, async () => {
    const plan = await buildSyncPlan({ ...options, home })
    if (revision !== plan.output.revision)
      throw new Error('预览已过期，请重新预览同步差异')
    let operations = plan.operations
    if (plan.pluginOperations.length) {
      const mcpPath = plan.target.mcp?.path
      const includesMcp = operations.some(
        (operation) => operation.path === mcpPath,
      )
      const servers = includesMcp
        ? fingerprint((await readMcp(plan.target)).section)
        : undefined
      await applyPluginOperations(plan.target, plan.pluginOperations)
      if (includesMcp) {
        const fresh = await buildSyncPlan({ ...options, home })
        const newServers = fingerprint((await readMcp(plan.target)).section)
        const fileChanges = (changes: SyncChange[]) =>
          changes.filter((change) => change.kind !== 'plugin')
        if (
          servers !== newServers ||
          fingerprint(fileChanges(plan.output.changes)) !==
            fingerprint(fileChanges(fresh.output.changes))
        ) {
          throw new Error('插件已同步，其他资源已变化，请重新预览。')
        }
        const updated = fresh.operations.find(
          (operation) => operation.path === mcpPath,
        )
        if (!updated) throw new Error('插件已同步，请重新预览 MCP 变更。')
        operations = operations.map((operation) =>
          operation.path === mcpPath ? updated : operation,
        )
      }
    }
    await applyFileOperations(home, operations)
    return plan.output
  })
}
