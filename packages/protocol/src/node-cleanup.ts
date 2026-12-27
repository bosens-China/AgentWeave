import { lstat, readdir, rm, rmdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type {
  PluginCleanupCandidate,
  PluginCleanupOutcomeItem,
  PluginCleanupResult,
} from './api.js'
import {
  BUILTIN_PLUGIN_CONTAINERS,
  TEMP_DIR_PREFIXES,
  candidateId,
  isAllowedManagedPath,
  isEmptyRealDirectory,
  isRealDirectory,
  pathKey,
  readManagedPiPackage,
  readPendingEntries,
  readPiActivePackages,
  recordPendingCleanup,
  writePendingEntries,
  type PendingCleanupEntry,
} from './node-cleanup-store.js'
import { underSyncLock } from './node-plugin-lock.js'
import { describeBusyFsError, isBusyFsError } from './node-tree-sync.js'

export { recordPendingCleanup }

async function hasPreservedBackup(stageDir: string): Promise<boolean> {
  // .agentweave-inplace-* 仅用于单次原地同步回滚，不承载人工恢复备份
  if (basename(stageDir).startsWith('.agentweave-inplace-')) return false
  for (const name of ['backup', 'before']) {
    const info = await lstat(join(stageDir, name)).catch(() => null)
    if (info) return true
  }
  return false
}

export async function inspectPluginCleanup(options: {
  home: string
  targetIds?: string[]
  plugins?: string[]
}): Promise<PluginCleanupResult> {
  const home = resolve(options.home)
  const targetFilter = options.targetIds?.length
    ? new Set(options.targetIds.map((t) => t.trim()).filter(Boolean))
    : null
  const pluginFilter = options.plugins?.length
    ? new Set(options.plugins.map((p) => p.trim()).filter(Boolean))
    : null

  const found = new Map<string, PluginCleanupCandidate>()
  const warnings: string[] = []
  const piActive = await readPiActivePackages(home)

  // 1. 扫描 Pi 未被引用的托管旧摘要目录 (<plugin>-<16位hex>)
  if (!targetFilter || targetFilter.has('pi')) {
    const piPackagesDir = join(home, '.pi/agent/agentweave-packages')
    if (piActive.ok && (await isRealDirectory(piPackagesDir))) {
      for (const entry of await readdir(piPackagesDir, {
        withFileTypes: true,
      })) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue
        const fullPath = resolve(join(piPackagesDir, entry.name))
        if (piActive.paths.has(pathKey(fullPath))) continue
        const match = /^(.+)-([a-f0-9]{16})$/u.exec(entry.name)
        const marker = await readManagedPiPackage(fullPath)
        if (!marker) continue
        const matched = match
          ? marker.id === match[1]
          : marker.managedBy === 'installer' && marker.id === entry.name
        if (!matched) continue
        const pluginId = marker.id
        if (pluginFilter && !pluginFilter.has(pluginId)) continue
        found.set(pathKey(fullPath), {
          id: candidateId('pi', fullPath),
          targetId: 'pi',
          targetName: 'Pi',
          pluginName: pluginId,
          path: fullPath,
          reason: 'pi-old-package',
        })
      }
    }
  }

  // 2. 扫描各平台插件容器下遗留的临时目录
  for (const container of BUILTIN_PLUGIN_CONTAINERS) {
    if (targetFilter && !targetFilter.has(container.targetId)) continue
    const dir = join(home, container.relDir)
    if (!(await isRealDirectory(dir))) continue
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue
      if (!TEMP_DIR_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) {
        continue
      }
      if (pluginFilter) continue
      const fullPath = resolve(join(dir, entry.name))
      if (await hasPreservedBackup(fullPath)) continue
      if (!found.has(pathKey(fullPath))) {
        found.set(pathKey(fullPath), {
          id: candidateId(container.targetId, fullPath),
          targetId: container.targetId,
          targetName: container.targetName,
          pluginName: entry.name,
          path: fullPath,
          reason: 'stale-temp',
        })
      }
    }
  }

  // 3. 核验 pending-cleanup.json 中的待清理记录
  const pendingRead = await readPendingEntries(home)
  if (pendingRead.warning) warnings.push(pendingRead.warning)
  for (const entry of pendingRead.items) {
    if (targetFilter && !targetFilter.has(entry.targetId)) continue
    if (pluginFilter && !pluginFilter.has(entry.pluginName)) continue
    const absPath = resolve(entry.path)
    const key = pathKey(absPath)
    if (found.has(key)) continue
    if (!isAllowedManagedPath(home, absPath)) continue
    if (
      entry.reason === 'stale-temp' &&
      !TEMP_DIR_PREFIXES.some((prefix) => basename(absPath).startsWith(prefix))
    ) {
      continue
    }
    if (entry.reason === 'occupied-empty-dir') {
      if (!(await isEmptyRealDirectory(absPath))) continue
    } else if (!(await isRealDirectory(absPath))) {
      continue
    }
    if (
      entry.targetId === 'pi' &&
      entry.reason === 'pi-old-package' &&
      (!piActive.ok || piActive.paths.has(key))
    ) {
      continue
    }
    found.set(key, {
      id: candidateId(entry.targetId, absPath),
      targetId: entry.targetId,
      targetName: entry.targetName,
      pluginName: entry.pluginName,
      path: absPath,
      reason: entry.reason,
    })
  }

  // 4. 扫描 ~/.agentweave/tmp 下未登记且不含回滚备份的残留临时目录
  if ((!targetFilter || targetFilter.has('agentweave')) && !pluginFilter) {
    const tmpDir = join(home, '.agentweave', 'tmp')
    if (await isRealDirectory(tmpDir)) {
      for (const entry of await readdir(tmpDir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue
        if (
          !TEMP_DIR_PREFIXES.some((prefix) => entry.name.startsWith(prefix))
        ) {
          continue
        }
        const fullPath = resolve(join(tmpDir, entry.name))
        if (found.has(pathKey(fullPath))) continue
        if (await hasPreservedBackup(fullPath)) continue
        found.set(pathKey(fullPath), {
          id: candidateId('agentweave', fullPath),
          targetId: 'agentweave',
          targetName: 'AgentWeave',
          pluginName: entry.name,
          path: fullPath,
          reason: 'stale-temp',
        })
      }
    }
  }

  // 5. 扫描 Codex / Claude Code 插件缓存中卸载/升级后遗留的 AgentWeave 空目录
  const nativeCacheTargets = [
    { targetId: 'codex', targetName: 'Codex', relDir: '.codex/plugins/cache' },
    {
      targetId: 'claude',
      targetName: 'Claude Code',
      relDir: '.claude/plugins/cache',
    },
  ] as const
  const agentWeaveMarketRe = /^agentweave-([a-z0-9._-]+)-([a-f0-9]{16,24})$/u
  for (const cacheTarget of nativeCacheTargets) {
    if (targetFilter && !targetFilter.has(cacheTarget.targetId)) continue
    const cacheDir = join(home, cacheTarget.relDir)
    if (!(await isRealDirectory(cacheDir))) continue
    for (const entry of await readdir(cacheDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue
      const match = agentWeaveMarketRe.exec(entry.name)
      if (!match) continue
      const pluginName = match[1]
      if (pluginFilter && !pluginFilter.has(pluginName)) continue
      const fullPath = resolve(join(cacheDir, entry.name))
      if (found.has(pathKey(fullPath))) continue
      if (!(await isEmptyRealDirectory(fullPath))) continue
      found.set(pathKey(fullPath), {
        id: candidateId(cacheTarget.targetId, fullPath),
        targetId: cacheTarget.targetId,
        targetName: cacheTarget.targetName,
        pluginName,
        path: fullPath,
        reason: 'occupied-empty-dir',
      })
    }
  }

  const items: PluginCleanupOutcomeItem[] = [...found.values()].map((item) => ({
    ...item,
    status: 'pending',
  }))
  return {
    dryRun: true,
    items,
    cleanedCount: 0,
    busyCount: 0,
    skippedCount: 0,
    ...(warnings.length ? { warnings } : {}),
  }
}

async function executeCleanupLocked(options: {
  home: string
  targetIds?: string[]
  plugins?: string[]
}): Promise<PluginCleanupResult> {
  const home = resolve(options.home)
  const preview = await inspectPluginCleanup({
    home,
    targetIds: options.targetIds,
    plugins: options.plugins,
  })
  const items: PluginCleanupOutcomeItem[] = []
  const cleanedKeys = new Set<string>()
  const busyEntries: Array<Omit<PendingCleanupEntry, 'recordedAt'>> = []
  let cleanedCount = 0
  let busyCount = 0
  let skippedCount = 0

  for (const candidate of preview.items) {
    const isEmptyKind = candidate.reason === 'occupied-empty-dir'
    const valid = isEmptyKind
      ? await isEmptyRealDirectory(candidate.path)
      : await isRealDirectory(candidate.path)
    if (!valid) {
      skippedCount++
      cleanedKeys.add(pathKey(candidate.path))
      items.push({
        ...candidate,
        status: 'skipped',
        message: isEmptyKind
          ? '目录已不存在或已重新包含文件，跳过清理'
          : '目录已不存在或不再是受管普通目录',
      })
      continue
    }
    try {
      if (isEmptyKind) {
        await rmdir(candidate.path)
      } else {
        await rm(candidate.path, { recursive: true, force: true })
      }
      cleanedCount++
      cleanedKeys.add(pathKey(candidate.path))
      items.push({ ...candidate, status: 'cleaned' })
    } catch (error) {
      if (isBusyFsError(error)) {
        busyCount++
        busyEntries.push({
          targetId: candidate.targetId,
          targetName: candidate.targetName,
          pluginName: candidate.pluginName,
          path: candidate.path,
          reason: candidate.reason,
        })
        const readable = describeBusyFsError(
          `清理残留目录「${basename(candidate.path)}」`,
          candidate.path,
          error,
        )
        items.push({
          ...candidate,
          status: 'busy',
          message: readable.message,
        })
      } else {
        skippedCount++
        items.push({
          ...candidate,
          status: 'skipped',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  // 仅在记录文件未损坏时更新 pending-cleanup.json：移除已清理和已失效的记录，保留仍然占用的
  const existingRead = await readPendingEntries(home)
  if (!existingRead.corrupted) {
    const remaining: PendingCleanupEntry[] = []
    for (const entry of existingRead.items) {
      const key = pathKey(entry.path)
      if (cleanedKeys.has(key)) continue
      const stillValid =
        entry.reason === 'occupied-empty-dir'
          ? await isEmptyRealDirectory(entry.path)
          : await isRealDirectory(entry.path)
      if (stillValid) remaining.push(entry)
    }
    await writePendingEntries(home, remaining)
    if (busyEntries.length) {
      await recordPendingCleanup(home, busyEntries)
    }
  }

  return {
    dryRun: false,
    items,
    cleanedCount,
    busyCount,
    skippedCount,
    ...(preview.warnings?.length ? { warnings: preview.warnings } : {}),
  }
}

export async function applyPluginCleanup(options: {
  home: string
  targetIds?: string[]
  plugins?: string[]
  dryRun?: boolean
}): Promise<PluginCleanupResult> {
  if (options.dryRun) {
    return inspectPluginCleanup({
      home: options.home,
      targetIds: options.targetIds,
      plugins: options.plugins,
    })
  }
  return underSyncLock(resolve(options.home), () =>
    executeCleanupLocked(options),
  )
}

/**
 * 供已持有 underSyncLock 的写操作在结束前顺手清理已核实残留。
 */
export async function cleanupVerifiedResidualsQuietly(
  home: string,
): Promise<PluginCleanupResult | null> {
  try {
    return await executeCleanupLocked({ home })
  } catch {
    return null
  }
}
