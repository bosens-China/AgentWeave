import type {
  Resource,
  SyncChange,
  SyncNotice,
  SyncPlan,
} from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { errorMessage } from '../errors.js'
import { baselineSlot, localRisk, syncHash } from './sync-baseline.js'
import { planComponents } from './sync-components.js'
import type {
  FileOperation,
  NativeTarget,
  PluginOperation,
  SectionPlan,
  SyncBaselines,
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

function sharedConsumers(targets: NativeTarget[], target: NativeTarget) {
  const paths = new Map<string, Promise<string>>()
  function canonical(path: string) {
    if (!paths.has(path)) paths.set(path, actualPath(path))
    return paths.get(path)!
  }
  const sharedByLocation = new Map<string, string[]>()
  return async (kind: Resource['kind'], path: string) => {
    if (kind !== 'skill' && kind !== 'instructions') return []
    const location = await canonical(kind === 'skill' ? target.skills : path)
    const key = `${kind}:${location}`
    const cached = sharedByLocation.get(key)
    if (cached) return cached
    const result: string[] = []
    for (const other of targets.filter(
      (t) => t.detected && t.id !== target.id,
    )) {
      const roots =
        kind === 'skill'
          ? [other.skills, ...other.sharedSkills]
          : (other.instructionsPaths ?? [])
      if ((await Promise.all(roots.map(canonical))).includes(location))
        result.push(other.name)
    }
    sharedByLocation.set(key, result)
    return result
  }
}

async function buildSyncPlan({
  home = homedir(),
  targetId,
  kinds,
  keys,
  mode = keys === undefined ? 'reconcile' : 'selected',
  baselines = {},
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
  if (mode !== 'selected' && mode !== 'reconcile')
    throw new Error('同步模式无效')
  const selective = mode === 'selected'
  if (
    selective &&
    (!Array.isArray(keys) ||
      !keys.length ||
      keys.some((k) => typeof k !== 'string'))
  )
    throw new Error('请至少选择一项要分发的资源')
  const selectedKeys = new Set(selective ? keys : [])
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
    ? resources.filter((r) => selectedKeys.has(keyOf(r)))
    : resources
  if (
    selective &&
    [...selectedKeys].some(
      (key) => !syncKinds.includes(candidates.get(key)!.kind),
    )
  ) {
    throw new Error('所选资源与本次同步类型不一致')
  }
  if (selective) {
    for (const key of selectedKeys) {
      const component = candidates.get(key)!
      if (key.includes('/') && component.kind === 'instructions')
        selectedResources.push(component)
    }
  }
  const notices: SyncNotice[] = []
  const updates: Record<string, SyncBaselines[string] | null> = {}
  const consumers = sharedConsumers(targets, target)
  const provided: NonNullable<SectionPlan['provided']> = []
  function installedProviders(
    entries: { resource: Resource; enabled?: boolean; provided?: Resource[] }[],
    planned: SyncChange[],
  ) {
    const changed = new Set(planned.map((c) => c.key.toLowerCase()))
    for (const entry of entries) {
      if (
        entry.enabled === false ||
        changed.has(keyOf(entry.resource).toLowerCase())
      )
        continue
      for (const component of entry.provided ?? entry.resource.components ?? [])
        provided.push({ plugin: entry.resource.name, resource: component })
    }
  }
  const plugins = resources
    .filter((r) => r.kind === 'plugin')
    .sort((a, b) => a.id.localeCompare(b.id))
  if (
    target.plugin &&
    !syncKinds.includes('plugin') &&
    syncKinds.some((kind) => kind === 'skill' || kind === 'mcp')
  ) {
    try {
      const snapshot = await readPlugins(target)
      warnings.push(...snapshot.warnings)
      installedProviders(snapshot.entries, [])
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
    let section: SectionPlan
    const componentOptions = {
      desired,
      plugins,
      provided,
      selectedKeys: selective ? selectedKeys : undefined,
      targetId,
      baselines,
      notices,
    }
    if (kind === 'skill') {
      const snapshot = await readSkills(target.skills, target)
      warnings.push(...snapshot.warnings)
      const allowDelete = planComponents({
        ...componentOptions,
        kind,
        entries: snapshot.entries,
        affectedTargets: await consumers(kind, target.skills),
      })
      section = await planSkills(
        target,
        snapshot,
        desired,
        allowDelete,
        warnings,
      )
      if (target.sharedSkills.length) {
        warnings.push(
          `${target.name} 还会读取共享的 Skills。本次同步对齐 ${target.skills}，共享位置为 ${target.sharedSkills.join('、')}`,
        )
      }
    } else if (kind === 'mcp') {
      const snapshot = await readMcp(target)
      warnings.push(...snapshot.warnings)
      const allowDelete = planComponents({
        ...componentOptions,
        kind,
        entries: [...snapshot.entries.values()],
        affectedTargets: [],
      })
      section = planMcp(target, snapshot, desired, allowDelete, warnings)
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
      installedProviders(snapshot.entries, section.changes)
      provided.push(...(section.provided ?? []))
      notices.push(...(section.notices ?? []))
    }
    for (const { id, path, local } of section.aligned ?? []) {
      updates[baselineSlot(targetId, kind, id, path)] = {
        local,
        central: syncHash(desired.get(id)!),
      }
    }
    for (const {
      beforeHash,
      afterHash,
      afterPath,
      ...change
    } of section.changes) {
      const id = change.key.slice(kind.length + 1)
      const slot = baselineSlot(targetId, kind, id, change.path)
      const item = desired.get(id)
      const central = item ? syncHash(item) : undefined
      const risk = localRisk(baselines[slot], beforeHash, central)
      // Exact duplicates can be safely removed even without an earlier baseline.
      const duplicate = notices.find(
        (n) =>
          n.reason === 'providedByPlugin' &&
          !n.retained &&
          n.kind === kind &&
          n.path === change.path &&
          (kind === 'skill' || n.key === change.key),
      )
      if (risk && !duplicate) change.localRisk = risk
      const shared = await consumers(kind, change.path)
      if (shared.length) change.affectedTargets = shared
      change.contentHash ??= fingerprint([beforeHash, afterHash])
      if (duplicate)
        change.contentHash = fingerprint([change.contentHash, duplicate])
      changes.push(change)
      if (afterPath) updates[slot] = null
      const destination = afterPath
        ? baselineSlot(targetId, kind, id, afterPath)
        : slot
      updates[destination] =
        afterHash && central ? { local: afterHash, central } : null
    }
    operations.push(...section.operations)
    pluginOperations.push(...(section.pluginOperations ?? []))
    if (section.skipped) Object.assign(skipped, section.skipped)
  }
  const affectedTargets = [
    ...new Set(
      changes.length
        ? [target.name, ...changes.flatMap((c) => c.affectedTargets ?? [])]
        : [],
    ),
  ]
  const messages = [...new Set(warnings)]
  const revision = fingerprint({
    home,
    targetId,
    syncKinds,
    keys: selective ? [...selectedKeys].sort() : null,
    changes,
    notices,
    updates,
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
    updates,
    output: { changes, notices, warnings: messages, affectedTargets, revision },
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
  recordBaselines,
  ...options
}: SyncOptions & {
  revision: string
  recordBaselines?: (
    updates: Record<string, SyncBaselines[string] | null>,
  ) => void
}): Promise<SyncPlan> {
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
    recordBaselines?.(plan.updates)
    return plan.output
  })
}
