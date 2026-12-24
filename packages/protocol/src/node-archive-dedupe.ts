import { createHash } from 'node:crypto'
import {
  ARCHIVE_BLOBS_DIR,
  ARCHIVE_INDEX_FILE,
  ARCHIVE_INDEX_VERSION,
} from './build-manifest.js'
import type { TarGzEntry } from './node-tar-gz.js'

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/u
const BLOBS_PREFIX = `${ARCHIVE_BLOBS_DIR}/`

export const MAX_TAR_GZ_EXPANDED_BYTES = 1024 * 1024 * 1024 // 1 GiB logical expanded limit

export function isInternalArchiveEntryPath(cleanedPath: string): boolean {
  return (
    cleanedPath === ARCHIVE_INDEX_FILE ||
    cleanedPath === ARCHIVE_BLOBS_DIR ||
    cleanedPath.startsWith(BLOBS_PREFIX)
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export type ExpandDeduplicatedOptions = {
  label: string
  maxFiles: number
  maxExpandedBytes: number
  validatePath?: (cleanedPath: string) => boolean
  pathFilter?: (cleanedPath: string) => boolean
  normalizePath: (
    rawPath: string,
    label: string,
    validatePath?: (cleanedPath: string) => boolean,
  ) => string
}

/**
 * Expands a content-addressed deduplicated AgentWeave archive (`.agentweave-archive.json`
 * + `.agentweave-blobs/<sha256>`) into logical tar entries while sharing underlying
 * `Buffer` references in memory and enforcing strict path, integrity, and size limits.
 */
function assertExpandedByteLimit(
  totalBytes: number,
  maxExpandedBytes: number,
  label: string,
): void {
  if (totalBytes <= maxExpandedBytes) return
  const limitText =
    maxExpandedBytes >= 1024 * 1024
      ? `${Math.round(maxExpandedBytes / (1024 * 1024))} MiB`
      : `${maxExpandedBytes} 字节`
  throw new Error(`${label}展开后体积超出安全上限（${limitText}），拒绝解压`)
}

export function expandDeduplicatedTarEntries(
  rawEntries: TarGzEntry[],
  options: ExpandDeduplicatedOptions,
): {
  entries: TarGzEntry[]
  fileCount: number
  totalBytes: number
} {
  const { label, maxFiles, maxExpandedBytes, validatePath, pathFilter } =
    options

  let indexEntry: Extract<TarGzEntry, { type: 'file' }> | null = null
  let hasBlobsDir = false
  const blobsByHash = new Map<string, Buffer>()
  const directEntries: TarGzEntry[] = []
  const seenDirectPaths = new Set<string>()
  let directFileCount = 0
  let directTotalBytes = 0

  for (const entry of rawEntries) {
    if (entry.path === ARCHIVE_INDEX_FILE) {
      if (entry.type !== 'file') {
        throw new Error(`${label}的去重索引条目无效：${ARCHIVE_INDEX_FILE}`)
      }
      if (indexEntry) {
        throw new Error(`${label}包含重复的去重索引文件：${ARCHIVE_INDEX_FILE}`)
      }
      indexEntry = entry
      continue
    }

    if (entry.path === ARCHIVE_BLOBS_DIR) {
      if (entry.type !== 'dir') {
        throw new Error(`${label}的去重对象目录条目无效：${ARCHIVE_BLOBS_DIR}`)
      }
      hasBlobsDir = true
      continue
    }

    if (entry.path.startsWith(BLOBS_PREFIX)) {
      if (entry.type !== 'file') {
        throw new Error(`${label}的去重对象目录包含非法子目录：${entry.path}`)
      }
      const hash = entry.path.slice(BLOBS_PREFIX.length)
      if (!SHA256_HEX_PATTERN.test(hash)) {
        throw new Error(`${label}的去重对象名称无效：${entry.path}`)
      }
      if (blobsByHash.has(hash)) {
        throw new Error(`${label}包含重复的去重对象：${entry.path}`)
      }
      blobsByHash.set(hash, entry.content)
      continue
    }

    if (validatePath && !validatePath(entry.path)) {
      throw new Error(`${label}包含不安全的路径，拒绝解压：${entry.path}`)
    }
    seenDirectPaths.add(entry.path)
    if (entry.type === 'file') {
      directFileCount += 1
      directTotalBytes += entry.content.length
    }
    directEntries.push(entry)
  }

  assertExpandedByteLimit(directTotalBytes, maxExpandedBytes, label)

  if (!indexEntry) {
    if (blobsByHash.size > 0 || hasBlobsDir) {
      throw new Error(
        `${label}包含去重对象目录（${ARCHIVE_BLOBS_DIR}）但缺少索引文件（${ARCHIVE_INDEX_FILE}）`,
      )
    }
    const filtered = pathFilter
      ? directEntries.filter((entry) => pathFilter(entry.path))
      : directEntries
    let fileCount = 0
    let totalBytes = 0
    for (const entry of filtered) {
      if (entry.type === 'file') {
        fileCount += 1
        totalBytes += entry.content.length
      }
    }
    return { entries: filtered, fileCount, totalBytes }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(
      indexEntry.content.toString('utf8').replace(/^\uFEFF/u, ''),
    )
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${label}去重索引 JSON 解析失败：${detail}`, {
      cause: error,
    })
  }

  if (!isRecord(parsed)) {
    throw new Error(`${label}去重索引格式无效（不是 JSON 对象）`)
  }
  if (parsed.version !== ARCHIVE_INDEX_VERSION) {
    const upgradeHint =
      typeof parsed.version === 'number' &&
      parsed.version > ARCHIVE_INDEX_VERSION
        ? '，请运行 npx @agentweave/install@latest 升级安装器后重试'
        : ''
    throw new Error(
      `${label}使用了不支持的去重索引版本（version=${String(parsed.version)}，当前仅支持 v${ARCHIVE_INDEX_VERSION}）${upgradeHint}`,
    )
  }
  if (!isRecord(parsed.entries)) {
    throw new Error(`${label}去重索引缺少有效的 entries 映射`)
  }

  const verifiedBlobs = new Set<string>()
  const expandedEntries: TarGzEntry[] = []
  let logicalFileCount = directFileCount
  let logicalTotalBytes = directTotalBytes

  for (const [rawPath, spec] of Object.entries(parsed.entries)) {
    const logicalPath = options.normalizePath(rawPath, label, validatePath)
    if (!logicalPath || isInternalArchiveEntryPath(logicalPath)) {
      throw new Error(`${label}去重索引包含无效或保留路径：${rawPath}`)
    }
    if (seenDirectPaths.has(logicalPath)) {
      throw new Error(
        `${label}去重索引与归档内条目存在路径冲突：${logicalPath}`,
      )
    }
    seenDirectPaths.add(logicalPath)

    if (!isRecord(spec) || typeof spec.blob !== 'string') {
      throw new Error(`${label}去重索引条目格式无效：${logicalPath}`)
    }
    if (!SHA256_HEX_PATTERN.test(spec.blob)) {
      throw new Error(
        `${label}去重索引引用的对象哈希格式无效（${logicalPath}）：${spec.blob}`,
      )
    }
    const blobContent = blobsByHash.get(spec.blob)
    if (!blobContent) {
      throw new Error(
        `${label}去重索引引用的内容对象不存在（${logicalPath}）：${spec.blob}`,
      )
    }
    if (!verifiedBlobs.has(spec.blob)) {
      const actualHash = createHash('sha256').update(blobContent).digest('hex')
      if (actualHash !== spec.blob) {
        throw new Error(`${label}去重内容对象完整性校验失败：${spec.blob}`)
      }
      verifiedBlobs.add(spec.blob)
    }

    let mode = 0o644
    if (spec.mode !== undefined) {
      if (
        typeof spec.mode !== 'number' ||
        !Number.isInteger(spec.mode) ||
        spec.mode < 0 ||
        spec.mode > 0o7777
      ) {
        throw new Error(
          `${label}去重索引包含无效文件权限（${logicalPath}）：${String(spec.mode)}`,
        )
      }
      mode = (spec.mode & 0o111) !== 0 ? 0o755 : 0o644
    }

    logicalFileCount += 1
    logicalTotalBytes += blobContent.length
    if (logicalFileCount > maxFiles) {
      throw new Error(
        `${label}包含过多文件（超过 ${maxFiles} 个），出于安全原因拒绝解压`,
      )
    }
    assertExpandedByteLimit(logicalTotalBytes, maxExpandedBytes, label)

    if (!pathFilter || pathFilter(logicalPath)) {
      expandedEntries.push({
        type: 'file',
        path: logicalPath,
        content: blobContent,
        mode,
      })
    }
  }

  const keptDirect = pathFilter
    ? directEntries.filter((entry) => pathFilter(entry.path))
    : directEntries
  const finalEntries = [...keptDirect, ...expandedEntries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )

  let fileCount = 0
  let totalBytes = 0
  for (const entry of finalEntries) {
    if (entry.type === 'file') {
      fileCount += 1
      totalBytes += entry.content.length
    }
  }
  return { entries: finalEntries, fileCount, totalBytes }
}
