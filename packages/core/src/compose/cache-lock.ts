import {
  COMPOSITION_LOCK_FILE,
  COMPOSITION_LOCK_VERSION,
  type CompositionLockEntry,
  type CompositionLockFile,
} from '@agentweave/protocol'
import { parseTarGzBuffer } from '@agentweave/protocol/node'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createTarGzBuffer, type TarEntry } from '../build/tar-encode.js'
import type { CoreTree } from '../types.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function resolveCompositionCacheDir(explicitDir?: string): string {
  const base =
    explicitDir?.trim() ||
    process.env.AGENTWEAVE_CACHE_DIR?.trim() ||
    join(homedir(), '.agentweave', 'cache')
  return resolve(base, 'imports')
}

/**
 * Computes a deterministic SHA-256 tree digest (`sha256-<hex>`) covering
 * file paths, executable permission bits, and raw file contents.
 */
export function computeSnapshotIntegrity(tree: CoreTree): string {
  const hash = createHash('sha256')
  for (const rel of Object.keys(tree.files).sort()) {
    const modeBit = ((tree.modes?.[rel] ?? 0) & 0o111) !== 0 ? '755' : '644'
    hash.update(rel)
    hash.update('\0')
    hash.update(modeBit)
    hash.update('\0')
    hash.update(Buffer.from(tree.files[rel], 'base64'))
    hash.update('\0')
  }
  return `sha256-${hash.digest('hex')}`
}

function cacheArchivePath(cacheImportsDir: string, integrity: string): string {
  const match = /^sha256-([0-9a-f]{64})$/u.exec(integrity)
  if (!match) {
    throw new Error(`无效的缓存完整性摘要：${integrity}`)
  }
  return join(cacheImportsDir, `${match[1]}.tar.gz`)
}

export async function writeCachedSnapshot(
  tree: CoreTree,
  explicitCacheDir?: string,
): Promise<string> {
  const integrity = computeSnapshotIntegrity(tree)
  const dir = resolveCompositionCacheDir(explicitCacheDir)
  const archivePath = cacheArchivePath(dir, integrity)

  const existing = await stat(archivePath).catch(() => null)
  if (existing?.isFile()) return integrity

  const entries: TarEntry[] = Object.keys(tree.files)
    .sort()
    .map((rel) => ({
      path: rel,
      content: Buffer.from(tree.files[rel], 'base64'),
      mode: ((tree.modes?.[rel] ?? 0) & 0o111) !== 0 ? 0o755 : 0o644,
    }))

  const gzBuffer = await createTarGzBuffer(entries)
  await mkdir(dirname(archivePath), { recursive: true })
  const tempPath = `${archivePath}.tmp-${process.pid}-${Date.now()}`
  try {
    await writeFile(tempPath, gzBuffer)
    await rename(tempPath, archivePath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
  return integrity
}

export async function readCachedSnapshot(
  integrity: string,
  explicitCacheDir?: string,
): Promise<CoreTree | null> {
  if (!/^sha256-[0-9a-f]{64}$/u.test(integrity)) return null
  const dir = resolveCompositionCacheDir(explicitCacheDir)
  const archivePath = cacheArchivePath(dir, integrity)

  let gzBuffer: Buffer
  try {
    gzBuffer = await readFile(archivePath)
  } catch {
    return null
  }

  try {
    const { entries } = await parseTarGzBuffer(gzBuffer, {
      label: '本地聚合缓存',
    })
    const files: Record<string, string> = {}
    const modes: Record<string, number> = {}
    for (const entry of entries) {
      if (entry.type !== 'file') continue
      files[entry.path] = entry.content.toString('base64')
      if ((entry.mode & 0o111) !== 0) {
        modes[entry.path] = 0o755
      }
    }
    const tree: CoreTree = Object.keys(modes).length
      ? { files, modes }
      : { files }
    if (computeSnapshotIntegrity(tree) !== integrity) {
      await rm(archivePath, { force: true }).catch(() => {})
      return null
    }
    return tree
  } catch {
    await rm(archivePath, { force: true }).catch(() => {})
    return null
  }
}

export async function readCompositionLock(
  repoRoot: string,
): Promise<CompositionLockFile | null> {
  const lockPath = join(resolve(repoRoot), COMPOSITION_LOCK_FILE)
  let rawText: string
  try {
    rawText = await readFile(lockPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText.replace(/^\uFEFF/u, ''))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`无法解析锁文件 ${COMPOSITION_LOCK_FILE}：${detail}`, {
      cause: error,
    })
  }
  if (!isRecord(parsed)) {
    throw new Error(
      `锁文件 ${COMPOSITION_LOCK_FILE} 格式或版本不受支持（期望 version: ${COMPOSITION_LOCK_VERSION}）`,
    )
  }
  if (
    typeof parsed.version === 'number' &&
    parsed.version > COMPOSITION_LOCK_VERSION
  ) {
    throw new Error(
      `锁文件 ${COMPOSITION_LOCK_FILE} 版本（v${parsed.version}）高于当前支持版本（v${COMPOSITION_LOCK_VERSION}），请升级 @agentweave/core 与 @agentweave/cli`,
    )
  }
  if (
    parsed.version !== COMPOSITION_LOCK_VERSION ||
    !isRecord(parsed.imports)
  ) {
    throw new Error(
      `锁文件 ${COMPOSITION_LOCK_FILE} 格式或版本不受支持（期望 version: ${COMPOSITION_LOCK_VERSION}）`,
    )
  }

  const imports: Record<string, CompositionLockEntry> = {}
  for (const [key, value] of Object.entries(parsed.imports)) {
    if (
      !isRecord(value) ||
      typeof value.source !== 'string' ||
      typeof value.requested !== 'string' ||
      (value.channel !== 'release' && value.channel !== 'git') ||
      typeof value.integrity !== 'string'
    ) {
      throw new Error(
        `锁文件 ${COMPOSITION_LOCK_FILE} 中的条目「${key}」格式无效`,
      )
    }
    if (
      value.archiveUrl !== undefined &&
      (typeof value.archiveUrl !== 'string' ||
        !value.archiveUrl.startsWith('https://'))
    ) {
      throw new Error(
        `锁文件 ${COMPOSITION_LOCK_FILE} 中的条目「${key}」包含非 HTTPS 的 archiveUrl`,
      )
    }
    if (
      value.commit !== undefined &&
      (typeof value.commit !== 'string' ||
        !/^[0-9a-f]{40}$/iu.test(value.commit))
    ) {
      throw new Error(
        `锁文件 ${COMPOSITION_LOCK_FILE} 中的条目「${key}」包含无效的 commit SHA`,
      )
    }
    imports[key] = {
      source: value.source,
      requested: value.requested,
      channel: value.channel,
      ...(typeof value.version === 'string' && { version: value.version }),
      ...(typeof value.resolvedRef === 'string' && {
        resolvedRef: value.resolvedRef,
      }),
      ...(typeof value.commit === 'string' && { commit: value.commit }),
      ...(typeof value.archiveUrl === 'string' && {
        archiveUrl: value.archiveUrl,
      }),
      integrity: value.integrity,
    }
  }

  return {
    version: COMPOSITION_LOCK_VERSION,
    imports,
  }
}

export async function writeCompositionLock(
  repoRoot: string,
  entries: Record<string, CompositionLockEntry>,
): Promise<string> {
  const lockPath = join(resolve(repoRoot), COMPOSITION_LOCK_FILE)
  const keys = Object.keys(entries).sort()
  if (keys.length === 0) {
    await rm(lockPath, { force: true }).catch(() => {})
    return lockPath
  }

  const sortedImports: Record<string, CompositionLockEntry> = {}
  for (const key of keys) {
    sortedImports[key] = entries[key]
  }
  const doc: CompositionLockFile = {
    version: COMPOSITION_LOCK_VERSION,
    imports: sortedImports,
  }
  const serialized = `${JSON.stringify(doc, null, 2)}\n`

  const current = await readFile(lockPath, 'utf8').catch(() => null)
  if (current === serialized) return lockPath

  const tempPath = `${lockPath}.tmp-${process.pid}-${Date.now()}`
  try {
    await writeFile(tempPath, serialized, 'utf8')
    await rename(tempPath, lockPath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
  return lockPath
}
