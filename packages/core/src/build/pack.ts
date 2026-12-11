import {
  BUILD_MANIFEST_FILE,
  RELEASE_BUNDLE_FILE,
  SUPPORTED_BUILD_MANIFEST_VERSIONS,
  type BuildManifest,
} from '@agentweave/protocol'
import { createHash } from 'node:crypto'
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { normalizeRelativePath } from '../config.js'
import { computeTreeIntegrity, safeChildPath } from './build-files.js'

const gzipAsync = promisify(gzip)

const TAR_BLOCK_SIZE = 512
const MAX_TAR_FILE_SIZE = 0o77777777777 // 8 GiB USTAR octal limit

export type TarEntry = {
  path: string
  content: Buffer
  mode: number
}

export type PackBuildArtifactsOptions = {
  /** Directory containing `agentweave-build.json`, or a project root containing `dist/agentweave-build.json`. */
  from: string
  /** Output `.tar.gz` file path. Defaults to `<from>/agentweave-dist.tar.gz`. */
  outFile?: string
}

export type PackBuildArtifactsResult = {
  archivePath: string
  buildDir: string
  files: number
  bytes: number
  sha256: string
  manifest: BuildManifest
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    const info = await stat(targetPath)
    return info.isFile()
  } catch {
    return false
  }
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
  // Fill checksum field with spaces before computing unsigned byte sum.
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

  // POSIX tar end-of-archive marker: two consecutive 512-byte zero blocks.
  chunks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2, 0))
  const tarBuffer = Buffer.concat(chunks)
  return gzipAsync(tarBuffer, { level: 9 })
}

async function resolveBuildDir(fromDir: string): Promise<string> {
  const absFrom = resolve(fromDir)
  const direct = join(absFrom, BUILD_MANIFEST_FILE)
  if (await fileExists(direct)) return absFrom

  const distCandidate = join(absFrom, 'dist', BUILD_MANIFEST_FILE)
  if (await fileExists(distCandidate)) return join(absFrom, 'dist')

  throw new Error(
    `未在「${absFrom}」或其 dist/ 目录下找到构建清单（${BUILD_MANIFEST_FILE}），请先运行 agentweave-core build`,
  )
}

function parseBuildManifest(
  rawText: string,
  manifestPath: string,
): BuildManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText.replace(/^\uFEFF/u, ''))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`无法解析构建清单 ${manifestPath}：${detail}`, {
      cause: error,
    })
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.version !== 'number' ||
    !(SUPPORTED_BUILD_MANIFEST_VERSIONS as readonly number[]).includes(
      parsed.version,
    ) ||
    !Array.isArray(parsed.targets) ||
    !parsed.targets.length
  ) {
    throw new Error(`构建清单格式无效或不包含可打包目标：${manifestPath}`)
  }
  return parsed as unknown as BuildManifest
}

async function collectDirFiles(
  absDir: string,
  baseDir: string,
): Promise<{ entries: TarEntry[]; base64ByRel: Record<string, string> }> {
  const entries: TarEntry[] = []
  const base64ByRel: Record<string, string> = {}

  async function walk(current: string) {
    const list = await readdir(current, { withFileTypes: true })
    for (const item of list.sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const fullPath = join(current, item.name)
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        throw new Error(
          `构建产物包含符号链接，出于安全原因拒绝打包：${fullPath}`,
        )
      }
      if (info.isDirectory()) {
        await walk(fullPath)
      } else if (info.isFile()) {
        const content = await readFile(fullPath)
        const archiveRel = relative(baseDir, fullPath).split(sep).join('/')
        const targetRel = relative(absDir, fullPath).split(sep).join('/')
        entries.push({
          path: archiveRel,
          content,
          mode: info.mode & 0o777,
        })
        base64ByRel[targetRel] = content.toString('base64')
      }
    }
  }

  await walk(absDir)
  return { entries, base64ByRel }
}

/**
 * Packs a Core build directory (`agentweave-build.json` + every declared target
 * directory + optional in-outDir marketplace files) into a release `.tar.gz`.
 */
export async function packBuildArtifacts(
  options: PackBuildArtifactsOptions,
): Promise<PackBuildArtifactsResult> {
  const absFrom = resolve(options.from)
  const buildDir = await resolveBuildDir(absFrom)
  const manifestPath = join(buildDir, BUILD_MANIFEST_FILE)
  const manifestRaw = await readFile(manifestPath)
  const manifest = parseBuildManifest(
    manifestRaw.toString('utf8'),
    manifestPath,
  )

  const entriesByPath = new Map<string, TarEntry>()
  entriesByPath.set(BUILD_MANIFEST_FILE, {
    path: BUILD_MANIFEST_FILE,
    content: manifestRaw,
    mode: 0o644,
  })

  const visitedTargetDirs = new Set<string>()
  let packedTargets = 0
  for (const target of manifest.targets) {
    if (
      target.files === 0 &&
      !target.integrity &&
      target.install?.supported === false
    ) {
      continue
    }
    if (typeof target.dir !== 'string' || !target.dir.trim()) {
      throw new Error(`构建清单包含无效目标目录：${target.targetId}`)
    }
    const normalizedDir = normalizeRelativePath(target.dir, 'target.dir')
    if (visitedTargetDirs.has(normalizedDir)) continue
    visitedTargetDirs.add(normalizedDir)

    const targetAbsDir = safeChildPath(buildDir, normalizedDir)
    if (!targetAbsDir) {
      throw new Error(`构建清单中的目标目录不安全：${target.dir}`)
    }
    const info = await lstat(targetAbsDir).catch(() => null)
    if (!info || info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`找不到构建目标目录：${targetAbsDir}`)
    }

    const { entries, base64ByRel } = await collectDirFiles(
      targetAbsDir,
      buildDir,
    )
    if (target.integrity) {
      const actualIntegrity = computeTreeIntegrity(base64ByRel)
      if (actualIntegrity !== target.integrity) {
        throw new Error(
          `目标「${target.targetId}」构建产物完整性校验失败（${target.dir} 与 ${BUILD_MANIFEST_FILE} 记录不一致），请重新运行 agentweave-core build`,
        )
      }
    }
    for (const entry of entries) {
      entriesByPath.set(entry.path, entry)
    }
    packedTargets++
  }
  if (packedTargets === 0) {
    throw new Error('构建清单中没有可打包的目标构建目录')
  }

  // Include marketplace manifests when they live inside buildDir.
  if (
    Array.isArray(manifest.marketplaceFiles) &&
    manifest.marketplaceFiles.length &&
    (manifest.marketplaceLocation !== 'root' || manifest.outDir === '.')
  ) {
    for (const relFile of manifest.marketplaceFiles) {
      const fullPath = safeChildPath(buildDir, relFile)
      if (!fullPath) continue
      const info = await lstat(fullPath).catch(() => null)
      if (!info || info.isSymbolicLink() || !info.isFile()) continue
      const normalized = normalizeRelativePath(relFile, 'marketplaceFile')
      entriesByPath.set(normalized, {
        path: normalized,
        content: await readFile(fullPath),
        mode: info.mode & 0o777,
      })
    }
  }

  const archiveEntries = [...entriesByPath.values()]
  const gzBuffer = await createTarGzBuffer(archiveEntries)
  const sha256 = createHash('sha256').update(gzBuffer).digest('hex')

  const archivePath = options.outFile
    ? resolve(options.outFile)
    : resolve(absFrom, RELEASE_BUNDLE_FILE)

  await mkdir(dirname(archivePath), { recursive: true })
  const tempPath = `${archivePath}.agentweave-tmp-${process.pid}-${Date.now()}`
  try {
    await writeFile(tempPath, gzBuffer)
    await rename(tempPath, archivePath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  }

  return {
    archivePath,
    buildDir,
    files: archiveEntries.length,
    bytes: gzBuffer.length,
    sha256,
    manifest,
  }
}
