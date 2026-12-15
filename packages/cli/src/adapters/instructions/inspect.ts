import {
  DEFAULT_INSTRUCTION_BLOCK_ID,
  extractManagedBlock,
  findManagedBlockIds,
  removeManagedBlock,
  type CleanInstructionBlockTarget,
  type CleanInstructionFilePreview,
  type PluginInstructionBlockStatus,
  type TargetInstructionFileSnapshot,
  type TargetInstructionPluginBlock,
} from '@agentweave/protocol'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { utf8Text } from '../../central/validation.js'
import { hasRuntimePluginDriver } from '../external/external.js'
import { optional, underSyncLock } from '../files.js'
import { openComponentLedger } from '../sync/ledger/component-ledger.js'
import { readPlugins } from '../plugin/plugins.js'
import { resolveTargets, targetFor } from '../targets.js'
import type { NativeTarget } from '../types.js'

const PLUGIN_BLOCK_PREFIX = `${DEFAULT_INSTRUCTION_BLOCK_ID}:`

function lineNumberAt(text: string, index: number): number {
  if (index <= 0) return 1
  return text.slice(0, index).split(/\r?\n/u).length
}

async function readInstalledPluginStatusMap(
  target: NativeTarget,
): Promise<Map<string, Exclude<PluginInstructionBlockStatus, 'orphaned'>>> {
  const statusMap = new Map<
    string,
    Exclude<PluginInstructionBlockStatus, 'orphaned'>
  >()
  const record = (
    id: string,
    status: Exclude<PluginInstructionBlockStatus, 'orphaned'>,
  ) => {
    const key = id.toLowerCase()
    const current = statusMap.get(key)
    if (!current || status === 'installed') {
      statusMap.set(key, status)
    }
  }

  // Fallback registry check for Codex / Claude so registered plugins without local cache are never falsely flagged as orphaned.
  if (target.plugin?.kind === 'codex') {
    try {
      const raw = await readFile(
        join(target.plugin.root, 'config.toml'),
        'utf8',
      )
      const parsed = parseToml(raw) as Record<string, unknown>
      const plugins = parsed.plugins
      if (plugins && typeof plugins === 'object' && !Array.isArray(plugins)) {
        for (const [nativeId, data] of Object.entries(plugins)) {
          const [id] = nativeId.split('@')
          if (!id) continue
          const enabled =
            !data ||
            typeof data !== 'object' ||
            (data as Record<string, unknown>).enabled !== false
          record(id, enabled ? 'installed' : 'disabled')
        }
      }
    } catch {
      // Missing or unreadable config.toml.
    }
  } else if (target.plugin?.kind === 'claude') {
    try {
      const raw = await readFile(
        join(target.plugin.root, 'plugins/installed_plugins.json'),
        'utf8',
      )
      const parsed = JSON.parse(raw) as Record<string, unknown>
      let enabledMap: Record<string, unknown> = {}
      try {
        const settingsRaw = await readFile(
          join(target.plugin.root, 'settings.json'),
          'utf8',
        )
        const settings = JSON.parse(settingsRaw) as Record<string, unknown>
        if (
          settings.enabledPlugins &&
          typeof settings.enabledPlugins === 'object' &&
          !Array.isArray(settings.enabledPlugins)
        ) {
          enabledMap = settings.enabledPlugins as Record<string, unknown>
        }
      } catch {
        // Optional settings.json.
      }
      const plugins = parsed.plugins
      if (plugins && typeof plugins === 'object' && !Array.isArray(plugins)) {
        for (const [nativeId, versions] of Object.entries(plugins)) {
          if (!Array.isArray(versions)) continue
          const hasUser = versions.some(
            (item) =>
              item &&
              typeof item === 'object' &&
              (item as Record<string, unknown>).scope === 'user',
          )
          if (!hasUser) continue
          const [id] = nativeId.split('@')
          if (!id) continue
          const enabled = enabledMap[nativeId] !== false
          record(id, enabled ? 'installed' : 'disabled')
        }
      }
    } catch {
      // Missing or unreadable installed_plugins.json.
    }
  }

  if (!target.plugin && !hasRuntimePluginDriver(target.pluginDriver)) {
    return statusMap
  }
  try {
    const snapshot = await readPlugins(target)
    for (const entry of snapshot.entries) {
      const enabled = 'enabled' in entry ? entry.enabled !== false : true
      record(entry.resource.id, enabled ? 'installed' : 'disabled')
    }
  } catch {
    // If plugin snapshot cannot be read, keep whatever registry entries were found.
  }
  return statusMap
}

export async function inspectTargetInstructions(options: {
  home?: string
  repositoryRoot?: string
  targetIds?: string[]
}): Promise<{ files: TargetInstructionFileSnapshot[] }> {
  const home = resolve(options.home ?? homedir())
  const allTargets = await resolveTargets({
    home,
    repositoryRoot: options.repositoryRoot,
  })
  const filter = options.targetIds?.length
    ? new Set(options.targetIds.map((id) => id.trim()).filter(Boolean))
    : null
  const targets = allTargets.filter((target) => {
    if (!target.instructionsPaths?.length) return false
    if (filter) return filter.has(target.id)
    return target.detected
  })

  const files: TargetInstructionFileSnapshot[] = []
  for (const target of targets) {
    const pluginStatus = await readInstalledPluginStatusMap(target)
    // 拆包插件没有原生安装目录，不能把仍在使用的规则列为可清理残留。
    if (!target.plugin) {
      const { records } = await openComponentLedger(home, target.id)
      for (const [key, entry] of records) {
        if (entry.detached && key.startsWith('instructions:plugin:')) {
          const id = key.slice('instructions:plugin:'.length).toLowerCase()
          if (!pluginStatus.has(id)) pluginStatus.set(id, 'installed')
        }
      }
    }
    const primaryPath = target.instructions
    const paths = target.instructionsPaths ?? []

    for (const filePath of paths) {
      const isOverride =
        Boolean(primaryPath) &&
        resolve(filePath) !== resolve(primaryPath!) &&
        filePath.toLowerCase().includes('.override.')
      const bytes = await optional((p) => readFile(p), filePath)
      if (bytes === null) {
        if (isOverride) continue
        files.push({
          targetId: target.id,
          targetName: target.name,
          path: filePath,
          exists: false,
          managed: false,
          rawContent: '',
          pluginBlocks: [],
        })
        continue
      }

      let rawContent: string
      try {
        rawContent = utf8Text(bytes)
      } catch (error) {
        files.push({
          targetId: target.id,
          targetName: target.name,
          path: filePath,
          exists: true,
          ...(isOverride && { isOverride: true }),
          managed: false,
          rawContent: '',
          pluginBlocks: [],
          error: error instanceof Error ? error.message : String(error),
        })
        continue
      }

      let managed = false
      let personalContent: string | undefined
      let fileError: string | undefined
      try {
        const personal = extractManagedBlock(
          rawContent,
          target.instructionsBlockId,
        )
        managed = personal.found
        if (personal.found) personalContent = personal.content
      } catch (error) {
        fileError = error instanceof Error ? error.message : String(error)
      }

      const pluginBlocks: TargetInstructionPluginBlock[] = []
      for (const blockId of findManagedBlockIds(
        rawContent,
        PLUGIN_BLOCK_PREFIX,
      )) {
        try {
          const match = extractManagedBlock(rawContent, blockId)
          if (!match.found) continue
          const pluginName = blockId.slice(PLUGIN_BLOCK_PREFIX.length)
          pluginBlocks.push({
            blockId,
            pluginName,
            status: pluginStatus.get(pluginName.toLowerCase()) ?? 'orphaned',
            content: match.content,
            startLine: lineNumberAt(rawContent, match.startIndex),
            endLine: lineNumberAt(rawContent, match.endIndex),
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          fileError = fileError ? `${fileError}；${message}` : message
        }
      }

      files.push({
        targetId: target.id,
        targetName: target.name,
        path: filePath,
        exists: true,
        ...(isOverride && { isOverride: true }),
        managed,
        rawContent,
        ...(personalContent !== undefined && { personalContent }),
        pluginBlocks,
        ...(fileError && { error: fileError }),
      })
    }
  }

  return { files }
}

function normalizeCleanItems(
  rawItems: CleanInstructionBlockTarget[],
): CleanInstructionBlockTarget[] {
  const deduped = new Map<string, CleanInstructionBlockTarget>()
  for (const item of rawItems) {
    const targetId = item.targetId.trim()
    const path = resolve(item.path.trim())
    const blockId = item.blockId.trim()
    if (!targetId || !path || !blockId.startsWith(PLUGIN_BLOCK_PREFIX)) {
      throw new Error(`无效的规则区块清理项：${item.blockId || '(空)'}`)
    }
    deduped.set(`${targetId}\0${path}\0${blockId}`, {
      targetId,
      path,
      blockId,
    })
  }
  return [...deduped.values()]
}

async function computeCleanPreviews(options: {
  home: string
  repositoryRoot?: string
  items: CleanInstructionBlockTarget[]
}): Promise<CleanInstructionFilePreview[]> {
  const normalized = normalizeCleanItems(options.items)
  if (!normalized.length) return []

  const allTargets = await resolveTargets({
    home: options.home,
    repositoryRoot: options.repositoryRoot,
  })

  const grouped = new Map<
    string,
    { target: NativeTarget; path: string; blockIds: string[] }
  >()

  for (const item of normalized) {
    const target = targetFor(allTargets, item.targetId)
    const allowedPaths = new Set(
      (target.instructionsPaths ?? []).map((p) => resolve(p)),
    )
    if (!allowedPaths.has(item.path)) {
      throw new Error(
        `拒绝修改非平台全局规则路径：${item.path}（目标 ${target.name}）`,
      )
    }
    const key = `${target.id}\0${item.path}`
    const group = grouped.get(key) ?? {
      target,
      path: item.path,
      blockIds: [],
    }
    group.blockIds.push(item.blockId)
    grouped.set(key, group)
  }

  const previews: CleanInstructionFilePreview[] = []
  for (const { target, path, blockIds } of grouped.values()) {
    const bytes = await optional((p) => readFile(p), path)
    if (bytes === null) continue
    const beforeText = utf8Text(bytes)
    let afterText = beforeText
    const removedIds: string[] = []
    for (const blockId of blockIds) {
      const removed = removeManagedBlock(afterText, blockId)
      if (removed.found) {
        afterText = removed.text
        removedIds.push(blockId)
      }
    }
    if (!removedIds.length) continue
    previews.push({
      targetId: target.id,
      targetName: target.name,
      path,
      blockIds: removedIds,
      beforeText,
      afterText,
      willDeleteFile: !afterText.trim(),
    })
  }

  return previews
}

export async function previewCleanInstructionBlocks(options: {
  home?: string
  repositoryRoot?: string
  items: CleanInstructionBlockTarget[]
}): Promise<{ previews: CleanInstructionFilePreview[] }> {
  const home = resolve(options.home ?? homedir())
  const previews = await computeCleanPreviews({
    home,
    repositoryRoot: options.repositoryRoot,
    items: options.items,
  })
  return { previews }
}

export async function applyCleanInstructionBlocks(options: {
  home?: string
  repositoryRoot?: string
  items: CleanInstructionBlockTarget[]
}): Promise<{ cleaned: CleanInstructionFilePreview[] }> {
  const home = resolve(options.home ?? homedir())
  return underSyncLock(home, async () => {
    const previews = await computeCleanPreviews({
      home,
      repositoryRoot: options.repositoryRoot,
      items: options.items,
    })
    for (const item of previews) {
      if (item.willDeleteFile) {
        await rm(item.path, { force: true })
      } else {
        await writeFile(item.path, item.afterText, 'utf8')
      }
    }
    return { cleaned: previews }
  })
}
