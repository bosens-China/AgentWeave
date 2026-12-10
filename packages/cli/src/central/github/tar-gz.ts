import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import type { Tree } from '../../adapters/types.js'
import { validFilePath } from '../../adapters/files.js'

const gunzipAsync = promisify(gunzip)

const TAR_BLOCK_SIZE = 512
const MAX_ARCHIVE_FILES = 10_000
export const MAX_RELEASE_ARCHIVE_BYTES = 256 * 1024 * 1024

function isZeroBlock(buffer: Buffer, offset: number): boolean {
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    if (buffer[offset + i] !== 0) return false
  }
  return true
}

function readAscii(buffer: Buffer, offset: number, length: number): string {
  const end = buffer.indexOf(0, offset)
  const sliceEnd = end === -1 || end > offset + length ? offset + length : end
  return buffer.subarray(offset, sliceEnd).toString('utf8')
}

function parseOctal(buffer: Buffer, offset: number, length: number): number {
  const raw = readAscii(buffer, offset, length).trim()
  if (!raw) return 0
  if (!/^[0-7]+$/u.test(raw)) {
    throw new Error(`Release 压缩包头部无效：${raw}`)
  }
  return Number.parseInt(raw, 8)
}

function verifyChecksum(buffer: Buffer, offset: number): void {
  const expected = parseOctal(buffer, offset + 148, 8)
  let unsignedSum = 0
  let signedSum = 0
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    const byte = i >= 148 && i < 156 ? 0x20 : buffer[offset + i]
    unsignedSum += byte
    signedSum += byte > 127 ? byte - 256 : byte
  }
  if (expected !== unsignedSum && expected !== signedSum) {
    throw new Error('Release 归档损坏或不是有效的 .tar.gz 文件')
  }
}

function parsePax(payload: Buffer): Record<string, string> {
  const result: Record<string, string> = {}
  let offset = 0
  while (offset < payload.length) {
    const spaceIdx = payload.indexOf(0x20, offset)
    if (spaceIdx === -1) break
    const len = Number.parseInt(
      payload.subarray(offset, spaceIdx).toString('ascii'),
      10,
    )
    if (!Number.isInteger(len) || len <= 0) break
    const end = offset + len
    if (end > payload.length) break
    const bodyEnd = payload[end - 1] === 0x0a ? end - 1 : end
    const body = payload.subarray(spaceIdx + 1, bodyEnd).toString('utf8')
    const eqIdx = body.indexOf('=')
    if (eqIdx > 0) result[body.slice(0, eqIdx)] = body.slice(eqIdx + 1)
    offset = end
  }
  return result
}

function normalizeTarPath(rawPath: string): string {
  let cleaned = rawPath.replace(/\\/gu, '/')
  while (cleaned.startsWith('./')) cleaned = cleaned.slice(2)
  cleaned = cleaned.replace(/\/+$/u, '')
  if (!cleaned || cleaned === '.') return ''
  if (
    cleaned.startsWith('/') ||
    /^[A-Za-z]:/u.test(cleaned) ||
    !validFilePath(cleaned)
  ) {
    throw new Error(`Release 归档包含不安全路径：${rawPath}`)
  }
  return cleaned
}

/**
 * Safely decodes a `.tar.gz` buffer directly into an in-memory Tree (`files` + `modes`).
 */
export async function readTarGzTree(
  gzBuffer: Buffer,
  {
    maxBytes = MAX_RELEASE_ARCHIVE_BYTES,
    maxFiles = MAX_ARCHIVE_FILES,
  }: { maxBytes?: number; maxFiles?: number } = {},
): Promise<{ files: Tree['files']; modes: Record<string, number> }> {
  let tarBuffer: Buffer
  try {
    tarBuffer = await gunzipAsync(gzBuffer, {
      maxOutputLength: maxBytes + TAR_BLOCK_SIZE * 4,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`无法解压 Release 归档：${detail}`, { cause: error })
  }

  const files: Tree['files'] = Object.create(null)
  const modes: Record<string, number> = Object.create(null)
  let offset = 0
  let count = 0
  let bytes = 0
  let globalPax: Record<string, string> = {}
  let nextPax: Record<string, string> | null = null
  let nextLongName: string | null = null

  while (offset + TAR_BLOCK_SIZE <= tarBuffer.length) {
    if (isZeroBlock(tarBuffer, offset)) break
    verifyChecksum(tarBuffer, offset)

    const rawName = readAscii(tarBuffer, offset, 100)
    const mode = parseOctal(tarBuffer, offset + 100, 8)
    let size = parseOctal(tarBuffer, offset + 124, 12)
    const typeflag = String.fromCharCode(tarBuffer[offset + 156])
    const prefix = readAscii(tarBuffer, offset + 345, 155)
    offset += TAR_BLOCK_SIZE

    if (typeflag === 'x' || typeflag === 'g' || typeflag === 'L') {
      const metaEnd = offset + size
      if (metaEnd > tarBuffer.length) {
        throw new Error('Release 归档内容被截断')
      }
      const meta = tarBuffer.subarray(offset, metaEnd)
      offset += Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE
      if (typeflag === 'x') nextPax = parsePax(meta)
      else if (typeflag === 'g') globalPax = { ...globalPax, ...parsePax(meta) }
      else nextLongName = meta.toString('utf8').replace(/\0+$/u, '')
      continue
    }

    const activePax = nextPax ? { ...globalPax, ...nextPax } : globalPax
    const activeLong = nextLongName
    nextPax = null
    nextLongName = null

    if (activePax.size) {
      const paxSize = Number.parseInt(activePax.size, 10)
      if (Number.isInteger(paxSize) && paxSize >= 0) size = paxSize
    }
    const dataEnd = offset + size
    if (dataEnd > tarBuffer.length) {
      throw new Error('Release 归档内容被截断')
    }
    const content = tarBuffer.subarray(offset, dataEnd)
    offset += Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE

    const combined =
      activePax.path ??
      activeLong ??
      (prefix ? `${prefix}/${rawName}` : rawName)

    if (typeflag === '5') {
      normalizeTarPath(combined)
      continue
    }
    if (typeflag === '0' || typeflag === '\0') {
      const rel = normalizeTarPath(combined)
      if (!rel) throw new Error(`Release 归档包含无效文件路径：${combined}`)
      count += 1
      bytes += content.length
      if (count > maxFiles || bytes > maxBytes) {
        throw new Error(
          `归档超出安全大小或文件数限制（${Math.round(maxBytes / (1024 * 1024))} MiB / ${maxFiles} 文件）`,
        )
      }
      files[rel] = content.toString('base64')
      if ((mode & 0o111) !== 0) modes[rel] = 0o755
      continue
    }
    if (['1', '2', '3', '4', '6'].includes(typeflag)) {
      throw new Error(
        `Release 归档包含符号链接或特殊文件，拒绝导入：${combined}`,
      )
    }
  }

  return { files, modes }
}
