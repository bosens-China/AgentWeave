import {
  removeManagedBlock,
  type PruneItem,
  type PruneSkippedItem,
  type Resource,
  type ResourceKind,
} from '@agentweave/protocol'
import { parseCodexAgentOwner } from '@agentweave/protocol/node'
import { readPluginSource } from '@agentweave/core'
import { join } from 'node:path'
import { matchBuiltinMcpRule } from '../builtin/builtin-rules.js'
import { matchesBuiltinMcp } from '../builtin/codex-builtin-mcp.js'
import { hasRuntimePluginDriver } from '../external/external.js'
import { fingerprint, keyOf, pathState, readTree } from '../files.js'
import { inspectTargetInstructions } from '../instructions/inspect.js'
import { isInstructionFileEmpty } from '../instructions/instructions.js'
import { planMcp, readMcp } from '../mcp/mcp.js'
import { readCodexAgentsDir } from '../plugin/codex-agents.js'
import { packagePayload } from '../plugin/plugin-convert.js'
import { executable } from '../plugin/plugin-install.js'
import { readPlugins } from '../plugin/plugins.js'
import type { NativeTarget } from '../types.js'
import type { SurvivingPluginSkill } from './prune-skills.js'
import type { PruneAction } from './prune-types.js'

export type FilterMatcher = (
  kind: ResourceKind,
  key: string,
  altKey?: string,
) => boolean

export async function planPruneTargetPlugins({
  home,
  target,
  centralPluginIds,
  matchesFilter,
  items,
  skipped,
  actions,
  warnings,
  allSurvivingPluginSkills,
}: {
  home: string
  target: NativeTarget
  centralPluginIds: Set<string>
  matchesFilter: FilterMatcher
  items: PruneItem[]
  skipped: PruneSkippedItem[]
  actions: PruneAction[]
  warnings: string[]
  allSurvivingPluginSkills: SurvivingPluginSkill[]
}) {
  const builtinPlugins = new Set<string>()
  const prunedPluginIds = new Set<string>()
  const survivingPluginSkills: SurvivingPluginSkill[] = []
  const supportsNativePlugin = Boolean(
    target.plugin || hasRuntimePluginDriver(target.pluginDriver),
  )
  if (!supportsNativePlugin) {
    return { builtinPlugins, prunedPluginIds, survivingPluginSkills }
  }

  const snapshot = await readPlugins(target)
  warnings.push(...snapshot.warnings)
  const piPruneIds = new Set<string>()
  const piPruneItems: PruneItem[] = []
  const codexAgentFiles =
    target.plugin?.kind === 'codex'
      ? await readCodexAgentsDir(target.plugin.root)
      : []
  const nativeCli =
    target.plugin?.kind === 'codex' || target.plugin?.kind === 'claude'
  let nativeBinaryChecked: boolean | null = null

  for (const entry of snapshot.entries) {
    const id = entry.resource.id
    const idLower = id.toLowerCase()
    const key = keyOf(entry.resource)
    if ('managedBy' in entry && entry.managedBy === 'builtin') {
      builtinPlugins.add(id)
    }
    const recordSurviving = () => {
      const provided =
        'provided' in entry && Array.isArray(entry.provided)
          ? entry.provided
          : entry.resource.components
      for (const comp of provided ?? []) {
        if (comp.kind === 'skill') {
          const pair = { plugin: entry.resource.name, resource: comp }
          survivingPluginSkills.push(pair)
          allSurvivingPluginSkills.push(pair)
        }
      }
    }
    if (centralPluginIds.has(idLower)) {
      recordSurviving()
      continue
    }
    if ('managedBy' in entry && entry.managedBy) {
      recordSurviving()
      if (matchesFilter('plugin', key)) {
        skipped.push({
          targetId: target.id,
          kind: 'plugin',
          key,
          name: entry.resource.name,
          path: entry.path,
          reason: entry.managedBy,
          message:
            entry.managedBy === 'builtin'
              ? '平台内置插件，严格保护不清理'
              : entry.managedBy === 'account'
                ? '由账号同步管理，严格保护不清理'
                : '随附清单无法核实，保护不清理',
        })
      }
      continue
    }
    if (!matchesFilter('plugin', key)) {
      recordSurviving()
      continue
    }
    if (nativeCli) {
      if (nativeBinaryChecked === null) {
        nativeBinaryChecked = Boolean(await executable(target))
      }
      if (!nativeBinaryChecked) {
        warnings.push(
          `缺少 ${target.name} 的命令行程序，无法卸载插件 ${entry.resource.name}`,
        )
        recordSurviving()
        continue
      }
    }

    prunedPluginIds.add(idLower)
    const item: PruneItem = {
      targetId: target.id,
      targetName: target.name,
      kind: 'plugin',
      key,
      id,
      name: entry.resource.name,
      path: entry.path,
      reason: 'not-in-store',
    }
    items.push(item)

    if (hasRuntimePluginDriver(target.pluginDriver)) {
      piPruneIds.add(idLower)
      piPruneItems.push(item)
    } else if (nativeCli) {
      const codexAgentPaths =
        target.plugin?.kind === 'codex'
          ? codexAgentFiles
              .filter(
                (f) => parseCodexAgentOwner(f.text)?.toLowerCase() === idLower,
              )
              .map((f) => join(target.plugin!.root, 'agents', f.fileName))
          : undefined
      actions.push({
        kind: 'native-plugin',
        item,
        target,
        pluginOp: {
          id,
          current: entry,
          beforeFingerprint: fingerprint(packagePayload(entry.resource)),
        },
        ...(codexAgentPaths?.length && { codexAgentPaths }),
      })
    } else {
      actions.push({ kind: 'dir-plugin', item, target })
    }
  }

  if (piPruneIds.size && hasRuntimePluginDriver(target.pluginDriver)) {
    const piPlan = await target.pluginDriver!.planPlugins!({
      target,
      home,
      snapshot,
      desired: new Map(),
      selective: true,
      deletedPluginIds: piPruneIds,
      warnings,
      helpers: { pathState, fingerprint, readTree, readPluginSource },
    })
    actions.push({
      kind: 'pi-plugins',
      items: piPruneItems,
      target,
      operations: piPlan.operations,
    })
  }

  return { builtinPlugins, prunedPluginIds, survivingPluginSkills }
}

export async function planPruneTargetMcps({
  target,
  centralMcps,
  centralPlugins,
  builtins,
  builtinPlugins,
  matchesFilter,
  items,
  skipped,
  actions,
  warnings,
}: {
  target: NativeTarget
  centralMcps: Set<string>
  centralPlugins: Resource[]
  builtins: Resource[]
  builtinPlugins: Set<string>
  matchesFilter: FilterMatcher
  items: PruneItem[]
  skipped: PruneSkippedItem[]
  actions: PruneAction[]
  warnings: string[]
}) {
  if (!target.mcp) return
  const snapshot = await readMcp(target)
  warnings.push(...snapshot.warnings)
  for (const invalid of snapshot.invalidEntries) {
    const key = `mcp:${invalid.id}`
    if (matchesFilter('mcp', key)) {
      skipped.push({
        targetId: target.id,
        kind: 'mcp',
        key,
        name: invalid.id,
        path: target.mcp.path,
        reason: 'unparseable',
        message: `无法解析的原配置，保护不清理：${invalid.reason}`,
      })
    }
  }
  const expectedMcps = new Set(centralMcps)
  if (!target.plugin) {
    for (const p of centralPlugins) {
      for (const c of p.components ?? []) {
        if (c.kind === 'mcp') expectedMcps.add(c.id)
      }
    }
  }
  const toDeleteIds = new Set<string>()
  const mcpItems: PruneItem[] = []
  for (const [id, entry] of snapshot.entries) {
    if (expectedMcps.has(id)) continue
    const key = keyOf(entry.resource)
    if (
      matchesBuiltinMcp(entry.resource, builtins, target.id) ||
      matchBuiltinMcpRule(entry.resource, {
        targetId: target.id,
        builtinPlugins,
      })
    ) {
      if (matchesFilter('mcp', key)) {
        skipped.push({
          targetId: target.id,
          kind: 'mcp',
          key,
          name: entry.resource.name,
          path: entry.path,
          reason: 'builtin',
          message: '平台内置 MCP，严格保护不清理',
        })
      }
      continue
    }
    if (!matchesFilter('mcp', key)) continue
    toDeleteIds.add(id)
    const item: PruneItem = {
      targetId: target.id,
      targetName: target.name,
      kind: 'mcp',
      key,
      id,
      name: entry.resource.name,
      path: entry.path,
      reason: 'not-in-store',
    }
    items.push(item)
    mcpItems.push(item)
  }
  if (toDeleteIds.size) {
    const section = planMcp(
      target,
      snapshot,
      new Map(),
      (entry) => toDeleteIds.has(entry.resource.id),
      warnings,
    )
    actions.push({
      kind: 'mcp-batch',
      items: mcpItems,
      target,
      operations: section.operations,
    })
  }
}

export async function planPruneTargetInstructions({
  home,
  repositoryRoot,
  target,
  prunedPluginIds,
  matchesFilter,
  items,
  actions,
}: {
  home: string
  repositoryRoot?: string
  target: NativeTarget
  prunedPluginIds: Set<string>
  matchesFilter: FilterMatcher
  items: PruneItem[]
  actions: PruneAction[]
}) {
  if (!target.instructionsPaths?.length) return
  const { files } = await inspectTargetInstructions({
    home,
    repositoryRoot,
    targetIds: [target.id],
  })
  for (const file of files) {
    const orphanBlocks = file.pluginBlocks.filter(
      (b) =>
        b.status === 'orphaned' ||
        prunedPluginIds.has(b.pluginName.toLowerCase()),
    )
    const matchedBlocks = orphanBlocks.filter((b) =>
      matchesFilter(
        'instructions',
        `instructions:${b.blockId}`,
        `instructions:plugin:${b.pluginName}`,
      ),
    )
    if (!matchedBlocks.length) continue
    let simulated = file.rawContent
    for (const b of matchedBlocks) {
      const res = removeManagedBlock(simulated, b.blockId)
      if (res.found) simulated = res.text
    }
    const willDeleteFile = isInstructionFileEmpty(file.path, simulated)
    const entries = matchedBlocks.map((b) => {
      const item: PruneItem = {
        targetId: target.id,
        targetName: target.name,
        kind: 'instructions',
        key: `instructions:${b.blockId}`,
        id: b.blockId,
        name: `${b.pluginName} 规则区块`,
        path: file.path,
        reason: 'orphaned-rule-block',
        blockId: b.blockId,
        willDeleteFile,
      }
      return {
        item,
        blockId: b.blockId,
        ...(b.status !== 'orphaned' && {
          requiredPluginId: b.pluginName.toLowerCase(),
        }),
      }
    })
    const fileItems = entries.map((e) => e.item)
    items.push(...fileItems)
    actions.push({
      kind: 'instruction-blocks',
      items: fileItems,
      target,
      path: file.path,
      entries,
    })
  }
}
