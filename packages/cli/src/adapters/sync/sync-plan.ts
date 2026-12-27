import type {
  Resource,
  SkillShadowConflict,
  SyncChange,
  SyncNotice,
  UntrackedItem,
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
import { planSkillSection } from './components/sync-skills-section.js'
import { collectSectionChanges } from './sync-section-changes.js'
import { finishSyncPlan } from './sync-plan-result.js'
import {
  buildDesiredMap,
  collectSyncKinds,
  computeCentralIds,
  filterProtectedResources,
  prepareSelectedResources,
  resolveSyncPolicySelection,
} from './sync-selection.js'
import { createSyncReaders } from './sync-readers.js'
import {
  collectUntrackedMcps,
  collectUntrackedPlugins,
} from './sync-untracked.js'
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
import { keyOf } from '../files.js'
import {
  planInstructions,
  readInstructions,
} from '../instructions/instructions.js'
import { planMcp } from '../mcp/mcp.js'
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
  syncPolicy: explicitPolicy,
}: SyncOptions) {
  home = resolve(home)
  const targets = await resolveTargets({ home, repositoryRoot })
  const target = targetFor(targets, targetId)
  const builtins = builtinMcps ?? (await readCodexBuiltinMcps(home))
  const filtered = filterProtectedResources(resources, builtins, targetId)
  const allCentralResources = filtered.resources
  const { protectedKeys } = filtered
  const warnings: string[] = []
  const skipped: Record<string, string> = {}
  const {
    excludedPluginIds,
    excludedMcpIds,
    excludedSkillIds,
    splitSkillIds,
    instructionsAllowed,
    resources: allowedResources,
    keys: effectiveKeys,
    selective,
    selectedKeys,
    deletedKeys,
    candidates,
    requestedPlugins,
  } = await resolveSyncPolicySelection({
    home,
    repositoryRoot,
    explicitPolicy,
    targets,
    target,
    allCentralResources,
    kinds,
    mode,
    keys,
    warnings,
    skipped,
  })
  resources = allowedResources
  keys = effectiveKeys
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
  const untracked: UntrackedItem[] = []
  const builtinPlugins = new Set<string>()
  const skillConflicts: SkillShadowConflict[] = []
  const codexAgents: Record<string, Record<string, string>> = {}
  // 其他平台的提示可能在同一批分发中变化，不能让已确认的写入计划失效。
  const advisoryWarnings: string[] = []
  const supportsNativePlugin = Boolean(
    target.plugin || hasRuntimePluginDriver(target.pluginDriver),
  )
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
  const { centralPluginIds, centralSkillIds, centralMcpIds } =
    computeCentralIds(resources, plugins, target, supportsNativePlugin)
  for (const kind of [...syncKinds].sort(
    (a, b) => Number(b === 'plugin') - Number(a === 'plugin'),
  )) {
    if (kind === 'plugin' && !supportsNativePlugin) continue
    const desired = buildDesiredMap({
      selectedResources,
      kind,
      extraKinds,
      targetId,
      protectedKeys,
      warnings,
      skipped,
    })
    let section: SectionPlan
    const componentKeys =
      selective || extraKinds.has(kind) ? selectedKeys : undefined
    let entries: Entry[] = []
    let nativeMcp: Record<string, unknown> = {}
    const retiring = new Set<string>(
      [...deletedKeys].filter((key) => key.startsWith(`${kind}:`)),
    )
    function components(local: Entry[], shared: Entry[]) {
      entries = local
      return planSyncComponents({
        local,
        shared,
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
        desired,
        notices,
        owners,
        choices,
        preferred,
        ledger,
        requestedPlugins,
        kinds,
        selective,
        retiring,
      })
    }
    if (kind === 'skill') {
      section = await planSkillSection({
        target,
        targets,
        targetId,
        skillRead,
        sharedRead,
        consumers,
        components,
        desired,
        ledger,
        sharedLedger,
        owners,
        preferred,
        plugins,
        sharedPaths,
        skipped,
        warnings,
        advisoryWarnings,
        provided,
        syncKinds,
        extraKinds,
        supportsNativePlugin,
        pluginReadIncomplete,
        selective,
        selectedKeys,
        cleanShared,
        cleanDuplicates,
        sharedCleanupPaths,
        skillConflicts,
        centralSkillIds,
        excludedSkillIds,
        splitSkillIds,
        untracked,
      })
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
        undefined,
        owners,
      )
      collectActiveRuntime(desired, section, runtimeOf, activeRuntime)
      if (!extraKinds.has('mcp')) {
        untracked.push(
          ...collectUntrackedMcps({
            target,
            entries: snapshot.entries.values(),
            centralMcpIds,
            excludedMcpIds,
            protectedKeys,
            builtins,
            builtinPlugins,
            deletedKeys: retiring,
          }),
        )
      }
    } else if (kind === 'instructions') {
      const read = await readInstructions(target)
      if (!instructionsAllowed) {
        section = { changes: [], operations: [] }
        for (const entry of read.entries) {
          if (!entry.managed) continue
          untracked.push({
            kind: 'instructions',
            key: 'instructions:agents',
            id: 'agents',
            name: '全局规则 (AGENTS.md)',
            path: entry.path,
            reason: 'excluded',
          })
        }
      } else {
        section = planInstructions(
          target,
          read,
          desired,
          selective,
          warnings,
          retiring.size > 0,
        )
      }
    } else {
      const deletedPluginIds = new Set(
        [...retiring].map((key) => key.slice('plugin:'.length).toLowerCase()),
      )
      const native = await planNativeDelivery({
        target,
        desired,
        selective,
        deletedPluginIds,
        ledger,
        warnings,
        skipped,
        preferred,
        choices,
      })
      const { snapshot } = native
      for (const entry of snapshot.entries) {
        if ('managedBy' in entry && entry.managedBy === 'builtin') {
          builtinPlugins.add(entry.resource.id)
        }
      }
      untracked.push(
        ...collectUntrackedPlugins({
          entries: snapshot.entries,
          centralPluginIds,
          excludedPluginIds,
          deletedPluginIds,
        }),
      )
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
    repositoryRoot,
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
    untracked,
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
