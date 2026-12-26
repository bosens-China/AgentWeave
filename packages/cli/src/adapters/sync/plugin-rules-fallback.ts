import {
  extractPluginSource,
  formatRulesForInstructionBlock,
} from '@agentweave/core'
import {
  extractManagedBlock,
  instructionsMatch,
  pluginInstructionBlockId,
  removeManagedBlock,
  upsertManagedBlock,
  type Resource,
  type SyncChange,
} from '@agentweave/protocol'
import { readFile } from 'node:fs/promises'
import { rulesFallbackEnabled } from '../../central/plugin/rules-config.js'
import type { ComponentRecord } from './ledger/component-ledger.js'
import { utf8Text } from '../../central/validation.js'
import { fingerprint, keyOf, optional, pathState } from '../files.js'
import type { FileOperation, NativeTarget } from '../types.js'

function targetUsesNativePluginRules(target: NativeTarget): boolean {
  if (!target.plugin) return false
  if (target.plugin.kind === 'cursor' || target.plugin.kind === 'antigravity') {
    return true
  }
  if (target.plugin.kind === 'custom') {
    const fmt = target.plugin.spec.rulesFormat ?? 'none'
    return fmt !== 'none'
  }
  return false
}

function extractFallbackRulesText(
  plugin: Resource,
  warnings: string[],
): { enabled: boolean; text: string } | null {
  if (!plugin.files || !Object.keys(plugin.files).length) return null
  const hasRulesFile = Object.keys(plugin.files).some((p) =>
    p.startsWith('rules/'),
  )
  if (!hasRulesFile) return { enabled: true, text: '' }
  if (!rulesFallbackEnabled(plugin.files, warnings))
    return { enabled: false, text: '' }
  const sourcePlatform =
    plugin.format && plugin.format !== 'portable' ? plugin.format : 'codex'
  try {
    const source = extractPluginSource(
      { files: plugin.files, modes: plugin.modes },
      sourcePlatform,
    )
    if (!source.config.rules.fallbackToInstructions) {
      return { enabled: false, text: '' }
    }
    return {
      enabled: true,
      text: formatRulesForInstructionBlock(source.rules),
    }
  } catch {
    return null
  }
}

type FileEditState = {
  path: string
  expected: string | null
  initialRaw: string | null
  currentText: string | null
  existingOp?: FileOperation
  dirty: boolean
}

async function loadFileState(
  filePath: string,
  operations: FileOperation[],
  cache: Map<string, FileEditState>,
): Promise<FileEditState> {
  const cached = cache.get(filePath)
  if (cached) return cached
  const existingOp = operations.find((op) => op.path === filePath)
  const bytes = await optional((p) => readFile(p), filePath)
  const initialRaw = bytes === null ? null : utf8Text(bytes)
  const currentText = existingOp ? (existingOp.text ?? null) : initialRaw
  const expected = existingOp ? existingOp.expected : await pathState(filePath)
  const state: FileEditState = {
    path: filePath,
    expected,
    initialRaw,
    currentText,
    existingOp,
    dirty: false,
  }
  cache.set(filePath, state)
  return state
}

export async function planPluginRulesFallback({
  target,
  requestedPlugins,
  records,
  selectedKeys,
  packaged,
  protectedPlugins,
  skipped,
  owners,
  operations,
  changes,
  warnings,
}: {
  target: NativeTarget
  requestedPlugins: Resource[]
  records: Map<string, ComponentRecord>
  selectedKeys?: Set<string>
  packaged: Set<string>
  protectedPlugins: Set<string>
  skipped: Record<string, string>
  owners: Map<string, string[]>
  operations: FileOperation[]
  changes: SyncChange[]
  warnings: string[]
}): Promise<Map<string, string>> {
  const deliveredRulesPaths = new Map<string, string>()
  if (
    targetUsesNativePluginRules(target) ||
    !target.instructionsPaths?.length
  ) {
    return deliveredRulesPaths
  }

  const prefix = 'instructions:plugin:'
  const requested = new Set(requestedPlugins.map((p) => p.id.toLowerCase()))
  const deletedPlugins = new Set(
    changes
      .filter(
        (c) =>
          c.kind === 'plugin' &&
          c.action === 'delete' &&
          c.key.startsWith('plugin:') &&
          !c.key.includes('/'),
      )
      .map((c) => c.key.slice('plugin:'.length).toLowerCase()),
  )
  const cleanupPlugins = new Map<string, { id: string; name: string }>()
  // vNext: only clean plugin rule blocks when explicitly targeted for deletion via selectedKeys/deletedPlugins,
  // or when a requested plugin's rules become empty/disabled. Orphaned blocks are cleaned by `prune`.
  for (const [key, record] of records) {
    if (!key.startsWith(prefix)) continue
    const id = key.slice(prefix.length)
    const lower = id.toLowerCase()
    if (requested.has(lower)) continue
    if (selectedKeys?.has('plugin:' + id) || deletedPlugins.has(lower)) {
      cleanupPlugins.set(id, { id, name: record.owners[0] ?? id })
    }
  }
  if (!requested.size && !cleanupPlugins.size) return deliveredRulesPaths

  const candidatePaths = [...new Set(target.instructionsPaths)]
  const defaultPath =
    target.instructions ?? candidatePaths[candidatePaths.length - 1]
  const overridePaths = candidatePaths.filter((p) => p !== defaultPath)
  const fileStates = new Map<string, FileEditState>()

  // Pick effective target path (first non-empty override, else defaultPath)
  let primaryPath = defaultPath
  for (const overridePath of overridePaths) {
    const state = await loadFileState(overridePath, operations, fileStates)
    if (state.currentText?.trim()) {
      primaryPath = overridePath
      break
    }
  }
  const siblingPaths = candidatePaths.filter((p) => p !== primaryPath)

  const desiredBlocks = new Map<
    string,
    { plugin: Resource; blockId: string; content: string }
  >()
  for (const plugin of requestedPlugins) {
    if (protectedPlugins.has(plugin.id)) continue
    if (skipped[keyOf(plugin)]) continue
    const deliveredComponent = (plugin.components ?? []).some(
      (comp) =>
        !skipped[keyOf(comp)] &&
        !skipped[keyOf(plugin) + '/' + keyOf(comp)] &&
        owners.get(keyOf(comp))?.includes(plugin.name),
    )
    const isDelivered = packaged.has(plugin.id) || deliveredComponent
    const extracted = extractFallbackRulesText(plugin, warnings)
    if (!extracted) continue
    if (extracted.enabled && extracted.text) {
      // 组件冲突或暂时无法分发时，保留上次成功写入的规则。
      if (!isDelivered) continue
      let blockId: string
      try {
        blockId = pluginInstructionBlockId(plugin.id)
      } catch {
        continue
      }
      desiredBlocks.set(plugin.id.toLowerCase(), {
        plugin,
        blockId,
        content: extracted.text,
      })
    } else if (records.has(prefix + plugin.id)) {
      cleanupPlugins.set(plugin.id, {
        id: plugin.id,
        name: plugin.name,
      })
    }
  }

  if (!desiredBlocks.size && !cleanupPlugins.size) {
    return deliveredRulesPaths
  }

  // 1. Upsert desired plugin rule blocks into primaryPath & clean duplicates from siblingPaths
  for (const { plugin, blockId, content } of desiredBlocks.values()) {
    try {
      const state = await loadFileState(primaryPath, operations, fileStates)
      const existingMatch =
        state.currentText !== null
          ? extractManagedBlock(state.currentText, blockId)
          : { found: false as const }

      if (
        !existingMatch.found ||
        !instructionsMatch(existingMatch.content, content)
      ) {
        const upserted = upsertManagedBlock(state.currentText, content, blockId)
        const wasMissing = state.currentText === null
        state.currentText = upserted.text
        state.dirty = true
        changes.push({
          action: wasMissing ? 'add' : 'overwrite',
          ...(!wasMissing && { detail: 'update-block' as const }),
          kind: 'instructions',
          key: `instructions:plugin:${plugin.id}`,
          name: `${plugin.name} 规则区块`,
          path: primaryPath,
          contentHash: fingerprint([blockId, content]),
        })
      }

      deliveredRulesPaths.set(plugin.id, primaryPath)
      records.set(prefix + plugin.id, {
        owners: [plugin.name],
        origin: 'created',
        ...(!packaged.has(plugin.id) && { detached: true }),
        path: primaryPath,
        hash: fingerprint([blockId, content]),
      })

      // Remove stale copies from sibling paths (e.g. AGENTS.md when AGENTS.override.md is active)
      for (const sibling of siblingPaths) {
        const sibState = await loadFileState(sibling, operations, fileStates)
        if (sibState.currentText === null) continue
        const removed = removeManagedBlock(sibState.currentText, blockId)
        if (!removed.found) continue
        sibState.currentText = removed.empty ? null : removed.text
        sibState.dirty = true
        changes.push({
          action: removed.empty ? 'delete' : 'overwrite',
          ...(!removed.empty && { detail: 'update-block' as const }),
          kind: 'instructions',
          key: `instructions:plugin:${plugin.id}`,
          name: `${plugin.name} 规则区块`,
          path: sibling,
          contentHash: fingerprint([blockId, null]),
        })
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      warnings.push(`${plugin.name} → ${target.name} 规则区块写入失败：${msg}`)
    }
  }

  // 2. Remove stale plugin rule blocks for deleted plugins or plugins whose rules were removed
  for (const { id, name } of cleanupPlugins.values()) {
    let blockId: string
    try {
      blockId = pluginInstructionBlockId(id)
    } catch {
      continue
    }
    let cleaned = true
    for (const filePath of candidatePaths) {
      try {
        const state = await loadFileState(filePath, operations, fileStates)
        if (state.currentText === null) continue
        const removed = removeManagedBlock(state.currentText, blockId)
        if (!removed.found) continue
        state.currentText = removed.empty ? null : removed.text
        state.dirty = true
        changes.push({
          action: removed.empty ? 'delete' : 'overwrite',
          ...(!removed.empty && { detail: 'update-block' as const }),
          kind: 'instructions',
          key: `instructions:plugin:${id}`,
          name: `${name} 规则区块`,
          path: filePath,
          contentHash: fingerprint([blockId, null]),
        })
      } catch (error) {
        cleaned = false
        const msg = error instanceof Error ? error.message : String(error)
        warnings.push(`${name} → ${target.name} 规则区块清理失败：${msg}`)
      }
    }
    if (cleaned) records.delete(prefix + id)
  }

  // 3. Flush dirty states into `operations` atomically (one FileOperation per path)
  for (const state of fileStates.values()) {
    if (!state.dirty) continue
    if (state.existingOp) {
      if (state.currentText === null) {
        delete state.existingOp.text
      } else {
        state.existingOp.text = state.currentText
      }
    } else {
      operations.push({
        path: state.path,
        expected: state.expected,
        ...(state.currentText !== null ? { text: state.currentText } : {}),
        beforeFingerprint: fingerprint(state.initialRaw ?? undefined),
      })
    }
  }

  return deliveredRulesPaths
}
