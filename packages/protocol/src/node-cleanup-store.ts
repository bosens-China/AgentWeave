import { createHash } from 'node:crypto'
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import type { PluginCleanupReason } from './api.js'

export type PendingCleanupEntry = {
  targetId: string
  targetName: string
  pluginName: string
  path: string
  reason: PluginCleanupReason
  recordedAt: string
}

type PendingCleanupFile = {
  version: 1
  items: PendingCleanupEntry[]
}

export type PendingReadResult = {
  items: PendingCleanupEntry[]
  corrupted: boolean
  warning?: string
}

export const BUILTIN_PLUGIN_CONTAINERS: Array<{
  targetId: string
  targetName: string
  relDir: string
}> = [
  { targetId: 'cursor', targetName: 'Cursor', relDir: '.cursor/plugins/local' },
  {
    targetId: 'antigravity',
    targetName: 'Antigravity',
    relDir: '.gemini/config/plugins',
  },
  { targetId: 'pi', targetName: 'Pi', relDir: '.pi/agent/agentweave-packages' },
  { targetId: 'claude', targetName: 'Claude Code', relDir: '.claude/plugins' },
  { targetId: 'codex', targetName: 'Codex', relDir: '.codex/plugins' },
]

export const TEMP_DIR_PREFIXES = [
  '.agentweave-install-',
  '.agentweave-sync-',
  '.agentweave-inplace-',
]

export function pathKey(targetPath: string): string {
  const abs = resolve(targetPath)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

export function pendingStorePath(home: string): string {
  return join(resolve(home), '.agentweave', 'installed', 'pending-cleanup.json')
}

export function candidateId(targetId: string, path: string): string {
  return createHash('sha256')
    .update(`${targetId}:${pathKey(path)}`)
    .digest('hex')
    .slice(0, 12)
}

function isWithinDir(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel !== '' && !rel.startsWith('..') && !/^[a-zA-Z]:/u.test(rel)
}

export async function readPendingEntries(
  home: string,
): Promise<PendingReadResult> {
  const file = pendingStorePath(home)
  try {
    const raw = (await readFile(file, 'utf8')).replace(/^\uFEFF/u, '')
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        items: [],
        corrupted: true,
        warning: `待清理记录文件格式异常，已保留原文件未修改：${file}`,
      }
    }
    if (parsed.version !== 1) {
      const versionLabel =
        typeof parsed.version === 'number'
          ? `v${parsed.version}`
          : String(parsed.version ?? '缺失')
      const hint =
        typeof parsed.version === 'number' && parsed.version > 1
          ? '，请升级 AgentWeave 后重试'
          : ''
      return {
        items: [],
        corrupted: true,
        warning: `待清理记录文件版本（${versionLabel}）不受支持，已保留原文件未修改${hint}：${file}`,
      }
    }
    if (!Array.isArray(parsed.items)) {
      return {
        items: [],
        corrupted: true,
        warning: `待清理记录文件格式异常，已保留原文件未修改：${file}`,
      }
    }
    const items = parsed.items.filter(
      (item): item is PendingCleanupEntry =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as PendingCleanupEntry).targetId === 'string' &&
        typeof (item as PendingCleanupEntry).targetName === 'string' &&
        typeof (item as PendingCleanupEntry).pluginName === 'string' &&
        typeof (item as PendingCleanupEntry).path === 'string' &&
        typeof (item as PendingCleanupEntry).reason === 'string',
    )
    return { items, corrupted: false }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { items: [], corrupted: false }
    }
    return {
      items: [],
      corrupted: true,
      warning: `待清理记录文件损坏，已保留原文件未修改：${file}`,
    }
  }
}

export async function writePendingEntries(
  home: string,
  items: PendingCleanupEntry[],
): Promise<void> {
  const file = pendingStorePath(home)
  if (!items.length) {
    await rm(file, { force: true }).catch(() => {})
    return
  }
  await mkdir(dirname(file), { recursive: true })
  const payload: PendingCleanupFile = { version: 1, items }
  await writeFile(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
}

export async function recordPendingCleanup(
  home: string,
  entries: Array<Omit<PendingCleanupEntry, 'recordedAt'>>,
): Promise<void> {
  if (!entries.length) return
  const existing = await readPendingEntries(home)
  if (existing.corrupted) return
  const map = new Map(existing.items.map((e) => [pathKey(e.path), e]))
  const now = new Date().toISOString()
  for (const entry of entries) {
    const abs = resolve(entry.path)
    map.set(pathKey(abs), { ...entry, path: abs, recordedAt: now })
  }
  await writePendingEntries(home, [...map.values()])
}

export async function readPiActivePackages(home: string): Promise<{
  ok: boolean
  paths: Set<string>
}> {
  const settingsPath = join(resolve(home), '.pi/agent/settings.json')
  try {
    const raw = (await readFile(settingsPath, 'utf8')).replace(/^\uFEFF/u, '')
    const doc = JSON.parse(raw) as Record<string, unknown>
    if (doc.packages !== undefined && !Array.isArray(doc.packages)) {
      return { ok: false, paths: new Set() }
    }
    const root = join(resolve(home), '.pi/agent')
    const active = new Set<string>()
    for (const item of (doc.packages as unknown[]) ?? []) {
      const source =
        typeof item === 'string'
          ? item
          : item && typeof item === 'object' && !Array.isArray(item)
            ? (item as Record<string, unknown>).source
            : undefined
      if (typeof source !== 'string') continue
      const abs = /^~[\\/]/u.test(source)
        ? resolve(home, source.slice(2))
        : resolve(root, source)
      active.add(pathKey(abs))
    }
    return { ok: true, paths: active }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { ok: true, paths: new Set() }
    }
    return { ok: false, paths: new Set() }
  }
}

export async function readManagedPiPackage(
  dirPath: string,
): Promise<{ id: string; managedBy?: string } | null> {
  const marker = join(dirPath, '.agentweave-package.json')
  try {
    const info = await lstat(marker)
    if (!info.isFile() || info.isSymbolicLink()) return null
    const parsed = JSON.parse(
      (await readFile(marker, 'utf8')).replace(/^\uFEFF/u, ''),
    ) as {
      id?: unknown
      managedBy?: unknown
    }
    if (typeof parsed.id !== 'string' || !parsed.id.trim()) return null
    return {
      id: parsed.id.trim(),
      ...(typeof parsed.managedBy === 'string' && {
        managedBy: parsed.managedBy,
      }),
    }
  } catch {
    return null
  }
}

export async function isRealDirectory(dirPath: string): Promise<boolean> {
  try {
    const info = await lstat(dirPath)
    return info.isDirectory() && !info.isSymbolicLink()
  } catch {
    return false
  }
}

export async function isEmptyRealDirectory(dirPath: string): Promise<boolean> {
  if (!(await isRealDirectory(dirPath))) return false
  try {
    return (await readdir(dirPath)).length === 0
  } catch {
    return false
  }
}

export function isAllowedManagedPath(
  home: string,
  targetPath: string,
): boolean {
  const absHome = resolve(home)
  if (
    isWithinDir(join(absHome, '.agentweave', 'installed'), targetPath) ||
    isWithinDir(join(absHome, '.agentweave', 'tmp'), targetPath)
  ) {
    return true
  }
  return BUILTIN_PLUGIN_CONTAINERS.some((c) =>
    isWithinDir(join(absHome, c.relDir), targetPath),
  )
}
