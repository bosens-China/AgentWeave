import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import {
  expandDeduplicatedTarEntries,
  isInternalArchiveEntryPath,
  MAX_TAR_GZ_EXPANDED_BYTES,
} from './node-archive-dedupe.js'

const gunzipAsync = promisify(gunzip)

export { MAX_TAR_GZ_EXPANDED_BYTES } from './node-archive-dedupe.js'
export const TAR_BLOCK_SIZE = 512
export const MAX_TAR_GZ_FILES = 10_000
export const MAX_TAR_GZ_BYTES = 256 * 1024 * 1024 // 256 MiB decompressed limit

export type TarGzEntry =
  | { type: 'dir'; path: string }
  | { type: 'file'; path: string; content: Buffer; mode: number }

export type ParseTarGzOptions = {
  maxBytes?: number
  maxExpandedBytes?: number
  maxFiles?: number
  label?: string
  validatePath?: (cleanedPath: string) => boolean
  pathFilter?: (cleanedPath: string) => boolean
}

function isZeroBlock(buffer: Buffer, offset: number): boolean {
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    if (buffer[offset + i] !== 0) return false
  }
  return true
}

function readNullTerminatedUtf8(
  buffer: Buffer,
  offset: number,
  length: number,
): string {
  const end = buffer.indexOf(0, offset)
  const sliceEnd = end === -1 || end > offset + length ? offset + length : end
  return buffer.subarray(offset, sliceEnd).toString('utf8')
}

function parseOctalField(
  buffer: Buffer,
  offset: number,
  length: number,
  label: string,
): number {
  const raw = readNullTerminatedUtf8(buffer, offset, length).trim()
  if (!raw) return 0
  if (!/^[0-7]+$/u.test(raw)) {
    throw new Error(`${label}头部数值字段无效：${raw}`)
  }
  return Number.parseInt(raw, 8)
}

function verifyHeaderChecksum(
  buffer: Buffer,
  offset: number,
  label: string,
): void {
  const expected = parseOctalField(buffer, offset + 148, 8, label)
  let unsignedSum = 0
  let signedSum = 0
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    const byte = i >= 148 && i < 156 ? 0x20 : buffer[offset + i]
    unsignedSum += byte
    signedSum += byte > 127 ? byte - 256 : byte
  }
  if (expected !== unsignedSum && expected !== signedSum) {
    throw new Error(`${label}损坏或不是有效的 tar.gz 归档（校验和不匹配）`)
  }
}

function parsePaxHeaders(payload: Buffer): Record<string, string> {
  const result: Record<string, string> = {}
  let offset = 0
  while (offset < payload.length) {
    const spaceIdx = payload.indexOf(0x20, offset)
    if (spaceIdx === -1) break
    const lengthText = payload.subarray(offset, spaceIdx).toString('ascii')
    const recordLength = Number.parseInt(lengthText, 10)
    if (!Number.isInteger(recordLength) || recordLength <= 0) break
    const recordEnd = offset + recordLength
    if (recordEnd > payload.length) break
    const bodyEnd = payload[recordEnd - 1] === 0x0a ? recordEnd - 1 : recordEnd
    const body = payload.subarray(spaceIdx + 1, bodyEnd).toString('utf8')
    const eqIdx = body.indexOf('=')
    if (eqIdx > 0) {
      result[body.slice(0, eqIdx)] = body.slice(eqIdx + 1)
    }
    offset = recordEnd
  }
  return result
}

function normalizeEntryPath(
  rawPath: string,
  label: string,
  validatePath?: (cleanedPath: string) => boolean,
): string {
  let cleaned = rawPath.replace(/\\/gu, '/')
  while (cleaned.startsWith('./')) {
    cleaned = cleaned.slice(2)
  }
  cleaned = cleaned.replace(/\/+$/u, '')
  if (!cleaned || cleaned === '.') return ''
  if (
    cleaned.startsWith('/') ||
    /^[A-Za-z]:/u.test(cleaned) ||
    cleaned.includes('\0')
  ) {
    throw new Error(`${label}包含不安全的路径，拒绝解压：${rawPath}`)
  }
  const parts = cleaned.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`${label}包含路径穿越片段，拒绝解压：${rawPath}`)
  }
  if (validatePath && !validatePath(cleaned)) {
    throw new Error(`${label}包含不安全的路径，拒绝解压：${rawPath}`)
  }
  return cleaned
}

/**
 * Safely decodes a `.tar.gz` buffer into validated entries.
 * Rejects symlinks, hardlinks, device nodes, path traversal, and oversized archives.
 */
export async function parseTarGzBuffer(
  gzBuffer: Buffer,
  options: ParseTarGzOptions = {},
): Promise<{
  entries: TarGzEntry[]
  fileCount: number
  totalBytes: number
}> {
  const maxBytes = options.maxBytes ?? MAX_TAR_GZ_BYTES
  const maxExpandedBytes =
    options.maxExpandedBytes ??
    Math.min(MAX_TAR_GZ_EXPANDED_BYTES, Math.max(maxBytes * 8, maxBytes))
  const maxFiles = options.maxFiles ?? MAX_TAR_GZ_FILES
  const label = options.label ?? '压缩包'
  const rawValidatePath = options.validatePath
    ? (cleanedPath: string) =>
        isInternalArchiveEntryPath(cleanedPath) ||
        options.validatePath!(cleanedPath)
    : undefined

  let tarBuffer: Buffer
  try {
    tarBuffer = await gunzipAsync(gzBuffer, {
      maxOutputLength: maxBytes + TAR_BLOCK_SIZE * 4,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`无法解压 .tar.gz 归档：${detail}`, { cause: error })
  }

  const entries: TarGzEntry[] = []
  let offset = 0
  let fileCount = 0
  let totalBytes = 0
  let globalPax: Record<string, string> = {}
  let nextPax: Record<string, string> | null = null
  let nextGnuLongName: string | null = null

  while (offset + TAR_BLOCK_SIZE <= tarBuffer.length) {
    if (isZeroBlock(tarBuffer, offset)) break
    verifyHeaderChecksum(tarBuffer, offset, label)

    const rawName = readNullTerminatedUtf8(tarBuffer, offset, 100)
    const mode = parseOctalField(tarBuffer, offset + 100, 8, label)
    let size = parseOctalField(tarBuffer, offset + 124, 12, label)
    const typeflag = String.fromCharCode(tarBuffer[offset + 156])
    const prefix = readNullTerminatedUtf8(tarBuffer, offset + 345, 155)
    offset += TAR_BLOCK_SIZE

    if (typeflag === 'x' || typeflag === 'g' || typeflag === 'L') {
      const metaEnd = offset + size
      if (metaEnd > tarBuffer.length) {
        throw new Error(`${label}内容被截断，解压失败`)
      }
      const metaContent = tarBuffer.subarray(offset, metaEnd)
      offset += Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE
      if (typeflag === 'x') {
        nextPax = parsePaxHeaders(metaContent)
      } else if (typeflag === 'g') {
        globalPax = { ...globalPax, ...parsePaxHeaders(metaContent) }
      } else {
        nextGnuLongName = metaContent.toString('utf8').replace(/\0+$/u, '')
      }
      continue
    }

    const activePax = nextPax ? { ...globalPax, ...nextPax } : globalPax
    const activeLongName = nextGnuLongName
    nextPax = null
    nextGnuLongName = null

    if (activePax.size) {
      const paxSize = Number.parseInt(activePax.size, 10)
      if (Number.isInteger(paxSize) && paxSize >= 0) {
        size = paxSize
      }
    }

    const dataStart = offset
    const dataEnd = dataStart + size
    if (dataEnd > tarBuffer.length) {
      throw new Error(`${label}内容被截断，解压失败`)
    }
    const content = tarBuffer.subarray(dataStart, dataEnd)
    offset += Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE

    const combinedName =
      activePax.path ??
      activeLongName ??
      (prefix ? `${prefix}/${rawName}` : rawName)

    if (typeflag === '5') {
      const relDir = normalizeEntryPath(combinedName, label, rawValidatePath)
      if (relDir) {
        entries.push({ type: 'dir', path: relDir })
      }
      continue
    }

    if (typeflag === '0' || typeflag === '\0') {
      const relFile = normalizeEntryPath(combinedName, label, rawValidatePath)
      if (!relFile) {
        throw new Error(`${label}包含无效文件路径：${combinedName}`)
      }
      fileCount += 1
      totalBytes += content.length
      if (fileCount > maxFiles) {
        throw new Error(
          `${label}包含过多文件（超过 ${maxFiles} 个），出于安全原因拒绝解压`,
        )
      }
      if (totalBytes > maxBytes) {
        throw new Error(
          `${label}解压体积超出安全上限（${Math.round(maxBytes / (1024 * 1024))} MiB），拒绝解压`,
        )
      }
      entries.push({ type: 'file', path: relFile, content, mode })
      continue
    }

    if (
      typeflag === '1' ||
      typeflag === '2' ||
      typeflag === '3' ||
      typeflag === '4' ||
      typeflag === '6'
    ) {
      throw new Error(
        `${label}包含符号链接或特殊文件（${combinedName}），出于安全原因拒绝解压`,
      )
    }
  }

  return expandDeduplicatedTarEntries(entries, {
    label,
    maxFiles,
    maxExpandedBytes,
    validatePath: options.validatePath,
    pathFilter: options.pathFilter,
    normalizePath: normalizeEntryPath,
  })
}
