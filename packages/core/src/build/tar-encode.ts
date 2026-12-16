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
