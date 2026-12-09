import type { Resource, SyncChange, SyncNotice } from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve, join } from 'node:path'
import { errorMessage } from '../errors.js'
import { sharedConsumers } from './shared-paths.js'
import { planNativeDelivery } from './native-delivery.js'
import { openComponentLedger, type Entry } from './component-ledger.js'
import { openSharedSkillsLedger } from './shared-skills-ledger.js'
import {
  planSyncComponents,
  installedProviders,
} from './sync-component-plan.js'
import { prepareSharedSkills } from './sync-shared-skills.js'
import { collectSectionChanges } from './sync-section-changes.js'
import { finishSyncPlan } from './sync-plan-result.js'
import { selectSyncResources } from './sync-selection.js'
import { matchesBuiltinMcp, readCodexBuiltinMcps } from './codex-builtin-mcp.js'
import type {
  FileOperation,
  PluginOperation,
  SectionPlan,
  SyncBaselines,
  SyncOptions,
} from './types.js'
import { hasRuntimePluginDriver } from './external.js'
import {
  actualPath,
  fingerprint,
  keyOf,
  object,
  validResourceId,
} from './files.js'
import { planInstructions, readInstructions } from './instructions.js'
import { planMcp, readMcp } from './mcp.js'
import { readPlugins } from './plugins.js'
import { planSkills, readSkills, sharedSkillWarnings } from './skills.js'
import { resolveTargets, targetFor } from './targets.js'

export async function buildSyncPlan({
  home = homedir(),
  repositoryRoot,
  targetId,
  kinds,
  keys,
  mode = keys === undefined ? 'reconcile' : 'selected',
  baselines = {},
  resources,
  cleanShared = false,
  cleanDuplicates = false,
  preferComponents = [],
  builtinMcps,
}: SyncOptions) {
  home = resolve(home)
  const targets = await resolveTargets({ home, repositoryRoot })
  const target = targetFor(targets, targetId)
  const builtins = builtinMcps ?? (await readCodexBuiltinMcps(home))
  const protectedKeys = new Set(
    Array.isArray(resources)
      ? resources
          .filter((resource) => matchesBuiltinMcp(resource, builtins))
          .map(keyOf)
      : [],
  )
  if (targetId === 'codex')
    for (const builtin of builtins) protectedKeys.add(keyOf(builtin))
  if (Array.isArray(resources))
    resources = resources.filter(
      (resource) => !matchesBuiltinMcp(resource, builtins),
    )
  const { selective, selectedKeys, candidates, requestedPlugins } =
    selectSyncResources({ target, kinds, resources, mode, keys })
  const syncKinds = [...new Set(kinds)].sort()
  const choices = new Set<string>()
  const preferred = new Set(preferComponents)
  const ledger = await openComponentLedger(home, targetId)
  const sharedLedger = await openSharedSkillsLedger(home)
  const extraKinds = new Set<Resource['kind']>()
  if (kinds.includes('plugin')) {
    for (const kind of ['skill', 'mcp'] as const) {
      const needed =
        requestedPlugins.some((p) =>
          p.components?.some((c) => c.kind === kind),
        ) || [...ledger.records.keys()].some((k) => k.startsWith(kind + ':'))
      if (target.kinds.includes(kind) && needed && !syncKinds.includes(kind)) {
        syncKinds.push(kind)
        extraKinds.add(kind)
      }
    }
  }
  const sharedPaths: Record<string, string> = {}
  const packaged = new Set<string>()
  const intactPackages = new Set<string>()
  const owners = new Map<string, string[]>()
  const protectedPlugins = new Set<string>()
  const sharedCleanupPaths: string[] = []
  const changes: SyncChange[] = []
  const warnings: string[] = []
  // 其他平台的提示可能在同一批分发中变化，不能让已确认的写入计划失效。
  const advisoryWarnings: string[] = []
  const supportsNativePlugin = Boolean(
    target.plugin || hasRuntimePluginDriver(target.pluginDriver),
  )
  for (const plugin of requestedPlugins) {
    if (!supportsNativePlugin) {
      warnings.push(plugin.name + ' → ' + target.name + '：拆分为独立组件')
      for (const name of plugin.unsupported ?? [])
        warnings.push(plugin.name + '：跳过 ' + name)
      if (!plugin.components?.length)
        warnings.push(plugin.name + ' 没有可独立分发的组件')
    }
    for (const c of plugin.components ?? []) {
      if (c.kind === 'skill' || c.kind === 'mcp') {
        selectedKeys.add(keyOf(plugin) + '/' + keyOf(c))
        if (!target.kinds.includes(c.kind))
          warnings.push(plugin.name + '：目标无法加载 ' + keyOf(c))
      } else if (!supportsNativePlugin)
        warnings.push(plugin.name + '：跳过 ' + keyOf(c))
    }
  }
  const skipped: Record<string, string> = {}
  const operations: FileOperation[] = []
  const pluginOperations: PluginOperation[] = []
  const selectedResources = selective
    ? resources.filter((r) => selectedKeys.has(keyOf(r)))
    : resources
  if (
    selective &&
    (keys ?? []).some((key) => !kinds.includes(candidates.get(key)!.kind))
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
  const plugins = resources
    .filter((r) => r.kind === 'plugin')
    .sort((a, b) => a.id.localeCompare(b.id))
  if (
    supportsNativePlugin &&
    !syncKinds.includes('plugin') &&
    syncKinds.some((kind) => kind === 'skill' || kind === 'mcp')
  ) {
    try {
      const snapshot = await readPlugins(target)
      warnings.push(...snapshot.warnings)
      installedProviders(provided, snapshot.entries, [])
    } catch (error) {
      warnings.push(
        `无法核对 ${target.name} 的插件组件，本次按独立资源处理：${errorMessage(error)}`,
      )
    }
  }
  const activeRuntime = new Set<string>()
  const runtimeTrees = new Map<string, Resource>()
  const runtimeOf = new Map<Resource, string>()
  let skills: ReturnType<typeof readSkills> | undefined
  let shared:
    | Promise<Awaited<ReturnType<typeof readSkills>>['entries']>
    | undefined
  let mcp: ReturnType<typeof readMcp> | undefined
  const sharedRead = () =>
    (shared ??= Promise.all(
      target.sharedSkills.map((path) => readSkills(path, target)),
    ).then((groups) => groups.flatMap((s) => s.entries)))
  const skillRead = () => (skills ??= readSkills(target.skills, target))
  const mcpRead = () => (mcp ??= readMcp(target))
  for (const kind of [...syncKinds].sort(
    (a, b) => Number(b === 'plugin') - Number(a === 'plugin'),
  )) {
    if (kind === 'plugin' && !supportsNativePlugin) continue
    const desired = new Map<string, Resource>()
    for (const resource of selectedResources) {
      if (extraKinds.has(kind) || !object(resource) || resource.kind !== kind)
        continue
      if (targetId === 'codex' && protectedKeys.has(keyOf(resource))) {
        const reason = '目标中的同名内置 MCP 由平台维护，本次保留'
        warnings.push(resource.name + '：' + reason)
        skipped[keyOf(resource)] = reason
        continue
      }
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
    const componentKeys =
      selective || extraKinds.has(kind) ? selectedKeys : undefined
    let entries: Entry[] = []
    let nativeMcp: Record<string, unknown> = {}
    const restore = new Map<string, Record<string, unknown>>()
    const retiring = new Set<string>()
    const unconvertible = new Set<string>()
    function components(
      local: Entry[],
      shared: Entry[],
      affected = new Map<string, string[]>(),
    ) {
      entries = local
      return planSyncComponents({
        local,
        shared,
        affected,
        kind,
        plugins,
        protectedPlugins,
        componentKeys,
        provided,
        home,
        runtimeTrees,
        runtimeOf,
        warnings,
        skipped,
        unconvertible,
        desired,
        targetId,
        baselines,
        notices,
        owners,
        choices,
        preferred,
        ledger,
        cleanDuplicates,
        requestedPlugins,
        kinds,
        selective,
        cleanShared,
        retiring,
        restore,
        sharedCleanupPaths,
      })
    }
    if (kind === 'skill') {
      const snapshot = await skillRead()
      const shared = await sharedRead()
      warnings.push(...snapshot.warnings)
      const affected = new Map(
        await Promise.all(
          snapshot.entries.map(
            async (e) => [e.path, await consumers(kind, e.path)] as const,
          ),
        ),
      )
      const allow = components(snapshot.entries, shared, affected)
      await prepareSharedSkills({
        desired,
        entries: snapshot.entries,
        shared,
        ledger,
        owners,
        preferred,
        plugins,
        sharedPaths,
        skipped,
        warnings,
      })
      const activeTargetIds = new Set(
        targets.filter((t) => t.detected).map((t) => t.id),
      )
      const targetNames = new Map(targets.map((t) => [t.id, t.name]))
      if (target.usesSharedSkills) {
        for (const [id, resource] of desired) {
          sharedLedger.markUsed(id, targetId, owners.get(keyOf(resource)))
        }
      }
      section = await planSkills(
        target,
        snapshot,
        desired,
        (entry) => {
          if (!allow(entry)) return false
          if (target.usesSharedSkills) {
            const { tracked, stillUsedBy } = sharedLedger.release(
              entry.resource.id,
              targetId,
              activeTargetIds,
            )
            if (!tracked && affected.get(entry.path)?.length && !cleanShared) {
              sharedCleanupPaths.push(entry.path)
              warnings.push(
                '保留其他平台正在读取的未登记共享 Skill：' + entry.path,
              )
              return false
            }
            if (stillUsedBy.length && !cleanShared) {
              sharedCleanupPaths.push(entry.path)
              const otherNames = stillUsedBy
                .map((id) => targetNames.get(id) ?? id)
                .join('、')
              warnings.push(
                `共享 Skill「${entry.resource.name}」仍被 ${otherNames} 使用，已移除 ${target.name} 引用并保留文件：${entry.path}`,
              )
              return false
            }
            if (stillUsedBy.length && cleanShared) {
              sharedLedger.drop(entry.resource.id)
            }
            return true
          }
          if (affected.get(entry.path)?.length) {
            sharedCleanupPaths.push(entry.path)
            if (!cleanShared) {
              warnings.push('共享 Skill 默认保留：' + entry.path)
              return false
            }
          }
          return true
        },
        warnings,
      )
      if (target.privateSkills) {
        const privateSnapshot = await readSkills(target.privateSkills, target)
        warnings.push(...privateSnapshot.warnings)
        const sharedSkillIds = new Set(
          [...desired.keys()].map((id) => id.toLowerCase()),
        )
        const sharedLocations = new Set<string>()
        for (const entry of snapshot.entries) {
          const id = entry.resource.id.toLowerCase()
          if (!selective) sharedSkillIds.add(id)
          if (sharedSkillIds.has(id))
            sharedLocations.add(await actualPath(entry.path))
        }
        for (const dup of privateSnapshot.entries) {
          if (!sharedSkillIds.has(dup.resource.id.toLowerCase())) continue
          const sharedPath = join(target.skills, dup.resource.id)
          const privatePath = await actualPath(dup.path)
          if (
            sharedLocations.has(privatePath) ||
            privatePath === (await actualPath(sharedPath))
          )
            continue
          if (cleanDuplicates) {
            section.changes.push({
              action: 'delete',
              key: keyOf(dup.resource),
              name: dup.resource.name,
              kind: 'skill',
              beforeHash: dup.physicalHash,
              path: dup.path,
            })
            section.operations.push({
              path: dup.path,
              expected: dup.expected,
              beforeFingerprint: fingerprint({
                files: dup.resource.files,
                modes: dup.resource.modes ?? {},
              }),
              verifyTree: !dup.flat,
            })
          } else {
            warnings.push(
              `${target.name} 的私有目录 ${dup.path} 与共享目录 ${sharedPath} 存在同名 Skill「${dup.resource.name}」，可勾选清理重复副本`,
            )
          }
        }
      }
      advisoryWarnings.push(
        ...(await sharedSkillWarnings(
          target,
          targets,
          snapshot.entries,
          desired,
        )),
      )
    } else if (kind === 'mcp') {
      const snapshot = await mcpRead()
      warnings.push(...snapshot.warnings)
      nativeMcp = snapshot.section
      const allowDelete = components([...snapshot.entries.values()], [])
      section = planMcp(
        target,
        snapshot,
        desired,
        (entry) =>
          !protectedKeys.has(keyOf(entry.resource)) && allowDelete(entry),
        warnings,
        restore,
      )
      for (const item of desired.values()) {
        if (section.skipped?.[keyOf(item)]) continue
        const root = runtimeOf.get(item)
        if (root) activeRuntime.add(root)
      }
    } else if (kind === 'instructions') {
      section = planInstructions(
        target,
        await readInstructions(target),
        desired,
        selective,
        warnings,
      )
    } else {
      const native = await planNativeDelivery({
        target,
        desired,
        selective,
        ledger,
        warnings,
        skipped,
        preferred,
        choices,
        readSkills: async () => [
          ...(await skillRead()).entries,
          ...(await sharedRead()),
        ],
        readMcp: async () => {
          const snapshot = await mcpRead()
          return [
            ...snapshot.entries.values(),
            ...snapshot.invalidEntries.map(({ id }) => ({
              resource: { kind: 'mcp' as const, id, name: id },
            })),
          ]
        },
      })
      const { snapshot } = native
      section = native.section
      entries = snapshot.entries
      for (const key of native.retiring) retiring.add(key)
      for (const id of native.packaged) packaged.add(id)
      for (const id of native.intactPackages) intactPackages.add(id)
      for (const id of native.protectedPlugins) protectedPlugins.add(id)
      for (const p of desired.values()) owners.set(keyOf(p), [p.name])
      installedProviders(provided, snapshot.entries, section.changes)
      provided.push(...(section.provided ?? []))
      notices.push(...(section.notices ?? []))
    }
    await collectSectionChanges({
      section,
      kind,
      retiring,
      ledger,
      entries,
      nativeMcp,
      owners,
      skipped,
      updates,
      targetId,
      desired,
      baselines,
      notices,
      consumers,
      changes,
      operations,
      pluginOperations,
    })
  }
  return finishSyncPlan({
    home,
    targetId,
    target,
    ledger,
    sharedLedger,
    kinds,
    syncKinds,
    requestedPlugins,
    selective,
    selectedKeys,
    cleanShared,
    cleanDuplicates,
    preferred,
    runtimeTrees,
    activeRuntime,
    operations,
    pluginOperations,
    changes,
    notices,
    updates,
    skipped,
    warnings,
    advisoryWarnings,
    choices,
    sharedCleanupPaths,
    sharedPaths,
    packaged,
    intactPackages,
    owners,
    provided,
    protectedPlugins,
  })
}
