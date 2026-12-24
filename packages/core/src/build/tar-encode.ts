import {
  ARCHIVE_BLOBS_DIR,
  ARCHIVE_INDEX_FILE,
  ARCHIVE_INDEX_VERSION,
  BUILD_MANIFEST_FILE,
  DEDUPED_ARCHIVE_MANIFEST_VERSION,
  type ArchiveIndex,
  type ArchiveIndexEntry,
  type BuildManifest,
} from '@agentweave/protocol'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { normalizeRelativePath } from '../config.js'

const gzipAsync = promisify(gzip)

const TAR_BLOCK_SIZE = 512
const MAX_TAR_FILE_SIZE = 0o77777777777 // 8 GiB USTAR octal limit

export type TarEntry = {
  path: string
  content: Buffer
  mode: number
}

function writeOctal(
  header: Buffer,
  offset: number,
  length: number,
  value: number,
): void {
  const octal = value.toString(8).padStart(length - 1, '0')
  header.write(`${octal}\0`, offset, length, 'ascii')
}

function formatPaxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`
  const bodyBytes = Buffer.byteLength(body, 'utf8')
  let total = bodyBytes + 1
  while (String(total).length + bodyBytes !== total) {
    total = String(total).length + bodyBytes
  }
  return Buffer.from(`${total}${body}`, 'utf8')
}

function buildUstarHeader(options: {
  name: string
  mode: number
  size: number
  typeflag: '0' | 'x'
}): Buffer {
  const header = Buffer.alloc(TAR_BLOCK_SIZE, 0)
  header.write(options.name, 0, 100, 'utf8')
  writeOctal(header, 100, 8, options.mode & 0o777)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, options.size)
  writeOctal(header, 136, 12, 0)
  header.fill(0x20, 148, 156)
  header.write(options.typeflag, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  writeOctal(header, 329, 8, 0)
  writeOctal(header, 337, 8, 0)

  let checksum = 0
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    checksum += header[i]
  }
  const chksumText = `${checksum.toString(8).padStart(6, '0')}\0 `
  header.write(chksumText, 148, 8, 'ascii')
  return header
}

function padTarBlock(content: Buffer): Buffer {
  const remainder = content.length % TAR_BLOCK_SIZE
  if (remainder === 0) return content
  return Buffer.concat([content, Buffer.alloc(TAR_BLOCK_SIZE - remainder, 0)])
}

function needsPaxHeader(entryPath: string): boolean {
  const byteLength = Buffer.byteLength(entryPath, 'utf8')
  if (byteLength > 100) return true
  for (let i = 0; i < entryPath.length; i += 1) {
    if (entryPath.charCodeAt(i) >= 0x80) return true
  }
  return false
}

function makeFallbackUstarName(entryPath: string, index: number): string {
  const ascii = entryPath.replace(/[^\x20-\x7e]/gu, '_')
  if (ascii.length <= 100) return ascii
  return `pax-entry-${index}-${ascii.slice(-70)}`.slice(0, 100)
}

/**
 * Encodes a list of regular files into a deterministic POSIX tar archive
 * (USTAR + PAX extended headers for long or non-ASCII paths), then gzips it.
 */
export async function createTarGzBuffer(entries: TarEntry[]): Promise<Buffer> {
  const sorted = [...entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )
  const chunks: Buffer[] = []

  for (const [index, entry] of sorted.entries()) {
    const normalized = normalizeRelativePath(entry.path, 'tarEntry')
    if (entry.content.length > MAX_TAR_FILE_SIZE) {
      throw new Error(`文件超出 tar 单文件大小上限：${normalized}`)
    }
    const mode = (entry.mode & 0o111) !== 0 ? 0o755 : 0o644

    if (needsPaxHeader(normalized)) {
      const paxPayload = formatPaxRecord('path', normalized)
      const paxHeader = buildUstarHeader({
        name: `PaxHeaders.0/entry-${index}`,
        mode: 0o644,
        size: paxPayload.length,
        typeflag: 'x',
      })
      chunks.push(paxHeader, padTarBlock(paxPayload))
    }

    const header = buildUstarHeader({
      name: needsPaxHeader(normalized)
        ? makeFallbackUstarName(normalized, index)
        : normalized,
      mode,
      size: entry.content.length,
      typeflag: '0',
    })
    chunks.push(header, padTarBlock(entry.content))
  }

  chunks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2, 0))
  const tarBuffer = Buffer.concat(chunks)
  return gzipAsync(tarBuffer, { level: 9 })
}

export type PackDeduplicationSummary = {
  uniqueBlobs: number
  dedupedFiles: number
  savedRawBytes: number
}

const ARCHIVE_BLOBS_PREFIX = `${ARCHIVE_BLOBS_DIR}/`

export function assertNoReservedArchivePaths(entries: TarEntry[]): void {
  const seen = new Set<string>()
  for (const entry of entries) {
    const normalized = normalizeRelativePath(entry.path, 'tarEntry')
    if (
      normalized === ARCHIVE_INDEX_FILE ||
      normalized === ARCHIVE_BLOBS_DIR ||
      normalized.startsWith(ARCHIVE_BLOBS_PREFIX)
    ) {
      throw new Error(`构建产物包含归档保留路径，拒绝打包：${normalized}`)
    }
    if (seen.has(normalized)) {
      throw new Error(`归档包含重复路径，拒绝打包：${normalized}`)
    }
    seen.add(normalized)
  }
}

/**
 * Deduplicates identical file contents across platform targets and source snapshots
 * into content-addressed `.agentweave-blobs/<sha256>` objects plus `.agentweave-archive.json`.
 */
export function deduplicateTarEntries(
  entries: TarEntry[],
  manifest: BuildManifest,
): {
  entries: TarEntry[]
  deduplicated?: PackDeduplicationSummary
} {
  assertNoReservedArchivePaths(entries)
  let manifestEntry: TarEntry | null = null
  const payloadEntries: TarEntry[] = []

  for (const entry of entries) {
    const normalized = normalizeRelativePath(entry.path, 'tarEntry')
    if (normalized === BUILD_MANIFEST_FILE) {
      manifestEntry = { ...entry, path: normalized }
    } else {
      payloadEntries.push({ ...entry, path: normalized })
    }
  }

  const byHash = new Map<string, TarEntry[]>()
  for (const entry of payloadEntries) {
    const hash = createHash('sha256').update(entry.content).digest('hex')
    const group = byHash.get(hash)
    if (group) {
      group.push(entry)
    } else {
      byHash.set(hash, [entry])
    }
  }

  let hasDuplicates = false
  for (const group of byHash.values()) {
    if (group.length >= 2) {
      hasDuplicates = true
      break
    }
  }
  if (!hasDuplicates) {
    return { entries }
  }

  const finalEntries: TarEntry[] = []
  const indexEntries: Record<string, ArchiveIndexEntry> = Object.create(null)
  let uniqueBlobs = 0
  let dedupedFiles = 0
  let savedRawBytes = 0

  if (manifestEntry) {
    const archivedManifest: BuildManifest = {
      ...manifest,
      version:
        manifest.version < DEDUPED_ARCHIVE_MANIFEST_VERSION
          ? DEDUPED_ARCHIVE_MANIFEST_VERSION
          : manifest.version,
    }
    finalEntries.push({
      path: BUILD_MANIFEST_FILE,
      content: Buffer.from(
        `${JSON.stringify(archivedManifest, null, 2)}\n`,
        'utf8',
      ),
      mode: 0o644,
    })
  }

  for (const [hash, group] of byHash.entries()) {
    if (group.length < 2) {
      finalEntries.push(group[0])
      continue
    }
    uniqueBlobs += 1
    dedupedFiles += group.length
    savedRawBytes += group[0].content.length * (group.length - 1)
    finalEntries.push({
      path: `${ARCHIVE_BLOBS_DIR}/${hash}`,
      content: group[0].content,
      mode: 0o644,
    })
    for (const item of group) {
      const isExec = (item.mode & 0o111) !== 0
      indexEntries[item.path] = isExec
        ? { blob: hash, mode: 0o755 }
        : { blob: hash }
    }
  }

  const sortedIndexEntries: Record<string, ArchiveIndexEntry> =
    Object.create(null)
  for (const key of Object.keys(indexEntries).sort()) {
    sortedIndexEntries[key] = indexEntries[key]
  }
  const archiveIndex: ArchiveIndex = {
    version: ARCHIVE_INDEX_VERSION,
    entries: sortedIndexEntries,
  }
  finalEntries.push({
    path: ARCHIVE_INDEX_FILE,
    content: Buffer.from(JSON.stringify(archiveIndex), 'utf8'),
    mode: 0o644,
  })

  return {
    entries: finalEntries,
    deduplicated: {
      uniqueBlobs,
      dedupedFiles,
      savedRawBytes,
    },
  }
}
