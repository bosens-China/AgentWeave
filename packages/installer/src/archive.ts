import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

const gunzipAsync = promisify(gunzip)

const TAR_BLOCK_SIZE = 512
const MAX_ARCHIVE_FILES = 10_000
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024 // 256 MiB decompressed limit

function isZeroBlock(buffer: Buffer, offset: number): boolean {
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    if (buffer[offset + i] !== 0) return false
  }
  return true
}

function readNullTerminatedAscii(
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
): number {
  const raw = readNullTerminatedAscii(buffer, offset, length).trim()
  if (!raw) return 0
  if (!/^[0-7]+$/u.test(raw)) {
    throw new Error(`压缩包头部数值字段无效：${raw}`)
  }
  return Number.parseInt(raw, 8)
}

function verifyHeaderChecksum(buffer: Buffer, offset: number): void {
  const expected = parseOctalField(buffer, offset + 148, 8)
  let unsignedSum = 0
  let signedSum = 0
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    const byte = i >= 148 && i < 156 ? 0x20 : buffer[offset + i]
    unsignedSum += byte
    signedSum += byte > 127 ? byte - 256 : byte
  }
  if (expected !== unsignedSum && expected !== signedSum) {
    throw new Error('压缩包损坏或不是有效的 tar.gz 归档（校验和不匹配）')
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
    // Record body sits between the space and trailing newline.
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

function normalizeArchiveEntryPath(rawPath: string): string {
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
    throw new Error(`压缩包包含不安全的路径，拒绝解压：${rawPath}`)
  }
  const parts = cleaned.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`压缩包包含路径穿越片段，拒绝解压：${rawPath}`)
  }
  return cleaned
}

function resolveContainedPath(destRoot: string, relPath: string): string {
  const absRoot = resolve(destRoot)
  const target = resolve(absRoot, relPath)
  if (target !== absRoot && !target.startsWith(`${absRoot}${sep}`)) {
    throw new Error(`压缩包条目越界目录，拒绝解压：${relPath}`)
  }
  return target
}

/**
 * Safely extracts a `.tar.gz` buffer into `destDir`.
 * Rejects symlinks, hardlinks, device nodes, path traversal, and oversized archives,
 * while preserving POSIX executable permissions.
 */
export async function extractTarGzBuffer(
  gzBuffer: Buffer,
  destDir: string,
): Promise<{ filesExtracted: number; bytesExtracted: number }> {
  let tarBuffer: Buffer
  try {
    tarBuffer = await gunzipAsync(gzBuffer, {
      maxOutputLength: MAX_ARCHIVE_BYTES + TAR_BLOCK_SIZE * 4,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`无法解压 .tar.gz 归档：${detail}`, { cause: error })
  }

  const absDest = resolve(destDir)
  await mkdir(absDest, { recursive: true })

  let offset = 0
  let filesExtracted = 0
  let bytesExtracted = 0
  let globalPax: Record<string, string> = {}
  let nextPax: Record<string, string> | null = null
  let nextGnuLongName: string | null = null

  while (offset + TAR_BLOCK_SIZE <= tarBuffer.length) {
    if (isZeroBlock(tarBuffer, offset)) {
      break
    }
    verifyHeaderChecksum(tarBuffer, offset)

    const rawName = readNullTerminatedAscii(tarBuffer, offset, 100)
    const mode = parseOctalField(tarBuffer, offset + 100, 8)
    let size = parseOctalField(tarBuffer, offset + 124, 12)
    const typeflag = String.fromCharCode(tarBuffer[offset + 156])
    const prefix = readNullTerminatedAscii(tarBuffer, offset + 345, 155)
    offset += TAR_BLOCK_SIZE

    if (typeflag === 'x' || typeflag === 'g' || typeflag === 'L') {
      const metaEnd = offset + size
      if (metaEnd > tarBuffer.length) {
        throw new Error('压缩包内容被截断，解压失败')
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
      throw new Error('压缩包内容被截断，解压失败')
    }
    const content = tarBuffer.subarray(dataStart, dataEnd)
    offset += Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE

    const combinedName =
      activePax.path ??
      activeLongName ??
      (prefix ? `${prefix}/${rawName}` : rawName)

    if (typeflag === '5') {
      const relDir = normalizeArchiveEntryPath(combinedName)
      if (relDir) {
        const targetDir = resolveContainedPath(absDest, relDir)
        await mkdir(targetDir, { recursive: true })
      }
      continue
    }

    if (typeflag === '0' || typeflag === '\0') {
      const relFile = normalizeArchiveEntryPath(combinedName)
      if (!relFile) {
        throw new Error(`压缩包包含无效文件路径：${combinedName}`)
      }
      filesExtracted += 1
      bytesExtracted += content.length
      if (filesExtracted > MAX_ARCHIVE_FILES) {
        throw new Error(
          `压缩包包含过多文件（超过 ${MAX_ARCHIVE_FILES} 个），出于安全原因拒绝解压`,
        )
      }
      if (bytesExtracted > MAX_ARCHIVE_BYTES) {
        throw new Error('压缩包解压体积超出安全上限（256 MiB），拒绝解压')
      }

      const targetFile = resolveContainedPath(absDest, relFile)
      await mkdir(dirname(targetFile), { recursive: true })
      await writeFile(targetFile, content)
      if (process.platform !== 'win32' && (mode & 0o111) !== 0) {
        await chmod(targetFile, mode & 0o777)
      }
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
        `压缩包包含符号链接或特殊文件（${combinedName}），出于安全原因拒绝安装`,
      )
    }
  }

  return { filesExtracted, bytesExtracted }
}

export async function extractTarGzFile(
  filePath: string,
  destDir: string,
): Promise<{ filesExtracted: number; bytesExtracted: number }> {
  const gzBuffer = await readFile(filePath)
  return extractTarGzBuffer(gzBuffer, destDir)
}
