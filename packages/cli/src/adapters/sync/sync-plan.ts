import type {
  Resource,
  SkillShadowConflict,
  SyncChange,
  SyncNotice,
} from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { sharedConsumers } from '../shared-paths.js'
import { planNativeDelivery } from '../plugin/native-delivery.js'
import { openComponentLedger, type Entry } from './ledger/component-ledger.js'
import { openSharedSkillsLedger } from './ledger/shared-skills-ledger.js'
import {
  collectActiveRuntime,
  planSyncComponents,
  installedProviders,
} from './components/sync-component-plan.js'
import {
  createSkillDeletePolicy,
  prepareSharedSkills,
} from './components/sync-shared-skills.js'
import { collectSectionChanges } from './sync-section-changes.js'
import { finishSyncPlan } from './sync-plan-result.js'
import {
  collectSyncKinds,
  filterProtectedResources,
  prepareSelectedResources,
  selectSyncResources,
} from './sync-selection.js'
import {
  planPrivateSkillDuplicates,
  resolveSkillConflictProviders,
} from './components/sync-private-skills.js'
import { createSyncReaders } from './sync-readers.js'
import {
  matchesBuiltinMcp,
  readCodexBuiltinMcps,
} from '../builtin/codex-builtin-mcp.js'
import type {
  FileOperation,
  PluginOperation,
  SectionPlan,
  SyncBaselines,
  SyncOptions,
} from '../types.js'
import { hasRuntimePluginDriver } from '../external/external.js'
import { keyOf, object, validResourceId } from '../files.js'
import {
  planInstructions,
  readInstructions,
} from '../instructions/instructions.js'
import { planMcp } from '../mcp/mcp.js'
import { planSkills, sharedSkillWarnings } from '../skills.js'
import { resolveTargets, targetFor } from '../targets.js'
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
  const filtered = filterProtectedResources(resources, builtins, targetId)
  resources = filtered.resources
  const { protectedKeys } = filtered
  const { selective, selectedKeys, deletedKeys, candidates, requestedPlugins } =
    selectSyncResources({ target, kinds, resources, mode, keys })
  const choices = new Set<string>()
  const preferred = new Set(preferComponents)
  const ledger = await openComponentLedger(home, targetId)
  const sharedLedger = await openSharedSkillsLedger(home)
  const { syncKinds, extraKinds } = collectSyncKinds({
    kinds,
    requestedPlugins,
    target,
    ledgerKeys: ledger.records.keys(),
  })
  const sharedPaths: Record<string, string> = {}
  const packaged = new Set<string>()
  const intactPackages = new Set<string>()
  const owners = new Map<string, string[]>()
  const protectedPlugins = new Set<string>()
  const sharedCleanupPaths: string[] = []
  const changes: SyncChange[] = []
  const warnings: string[] = []
  const skillConflicts: SkillShadowConflict[] = []
  const codexAgents: Record<string, Record<string, string>> = {}
  // 其他平台的提示可能在同一批分发中变化，不能让已确认的写入计划失效。
  const advisoryWarnings: string[] = []
  const supportsNativePlugin = Boolean(
    target.plugin || hasRuntimePluginDriver(target.pluginDriver),
  )
  const skipped: Record<string, string> = {}
  const operations: FileOperation[] = []
  const pluginOperations: PluginOperation[] = []
  const selectedResources = prepareSelectedResources({
    requestedPlugins,
    supportsNativePlugin,
    target,
    warnings,
    selectedKeys,
    selective,
    resources,
    keys,
    kinds,
    candidates,
  })
  const notices: SyncNotice[] = []
  const updates: Record<string, SyncBaselines[string] | null> = {}
  const consumers = sharedConsumers(targets, target)
  let pluginReadIncomplete = false
  const provided: NonNullable<SectionPlan['provided']> = []
  const plugins = resources
    .filter((r) => r.kind === 'plugin')
    .sort((a, b) => a.id.localeCompare(b.id))
  const activeRuntime = new Set<string>()
  const runtimeTrees = new Map<string, Resource>()
  const runtimeOf = new Map<Resource, string>()
  const { sharedRead, skillRead, mcpRead } = createSyncReaders(target)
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
    const retiring = new Set<string>(
      [...deletedKeys].filter((key) => key.startsWith(`${kind}:`)),
    )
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
        notices,
        owners,
        choices,
        preferred,
        ledger,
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
      if (target.usesSharedSkills) {
        for (const [id, resource] of desired) {
          sharedLedger.markUsed(id, targetId, owners.get(keyOf(resource)))
        }
      }
      const { pluginSkills, canClean } = await resolveSkillConflictProviders({
        target,
        provided,
        syncKinds,
        supportsNativePlugin,
        pluginReadIncomplete,
        selectedKeys: selective ? selectedKeys : undefined,
        warnings,
      })
      section = await planSkills(
        target,
        snapshot,
        desired,
        createSkillDeletePolicy({
          target,
          targets,
          allow,
          pluginSkills: canClean ? pluginSkills : null,
          sharedLedger,
          affected,
          cleanShared,
          sharedCleanupPaths,
          warnings,
        }),
        warnings,
      )
      await planPrivateSkillDuplicates({
        target,
        snapshot,
        shared,
        desired,
        pluginSkills,
        affected,
        selective,
        cleanDuplicates: cleanDuplicates && canClean,
        section,
        warnings,
        skillConflicts,
      })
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
          !protectedKeys.has(keyOf(entry.resource)) &&
          !matchesBuiltinMcp(entry.resource, builtins, target.id) &&
          allowDelete(entry),
        warnings,
        restore,
        owners,
      )
      collectActiveRuntime(desired, section, runtimeOf, activeRuntime)
    } else if (kind === 'instructions') {
      section = planInstructions(
        target,
        await readInstructions(target),
        desired,
        selective,
        warnings,
        retiring.size > 0,
      )
    } else {
      const native = await planNativeDelivery({
        target,
        desired,
        selective,
        deletedPluginIds: new Set(
          [...retiring].map((key) => key.slice('plugin:'.length).toLowerCase()),
        ),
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
      pluginReadIncomplete = snapshot.warnings.length > 0
      section = native.section
      entries = snapshot.entries
      for (const key of native.retiring) retiring.add(key)
      for (const id of native.packaged) packaged.add(id)
      for (const id of native.intactPackages) intactPackages.add(id)
      for (const id of native.protectedPlugins) protectedPlugins.add(id)
      for (const p of desired.values()) owners.set(keyOf(p), [p.name])
      installedProviders(provided, snapshot.entries, section.changes)
      provided.push(...(section.provided ?? []))
      if (section.codexAgents) Object.assign(codexAgents, section.codexAgents)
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
    skillConflicts,
    codexAgents,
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
