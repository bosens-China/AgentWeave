import {
  BUILD_MANIFEST_FILE,
  RELEASE_BUNDLE_FILE,
  SOURCE_SNAPSHOT_DIR,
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
import { buildSourceSnapshotTree } from '../compose/snapshot.js'
import { normalizeRelativePath } from '../config.js'
import type { CoreTree } from '../types.js'
import {
  computeTreeIntegrity,
  isDirectory,
  safeChildPath,
} from './build-files.js'
import { loadPluginProjectSources } from './build-prepare.js'
import {
  assertNoReservedArchivePaths,
  createTarGzBuffer,
  deduplicateTarEntries,
  type PackDeduplicationSummary,
  type TarEntry,
} from './tar-encode.js'

export {
  createTarGzBuffer,
  deduplicateTarEntries,
  type PackDeduplicationSummary,
  type TarEntry,
} from './tar-encode.js'

export type PackBuildArtifactsOptions = {
  /** Directory containing `agentweave-build.json`, or a project root containing `dist/agentweave-build.json`. */
  from: string
  /** Output `.tar.gz` file path. Defaults to `<from>/agentweave-dist.tar.gz`. */
  outFile?: string
  /** Optional pre-collected canonical source snapshots keyed by plugin name. */
  sourceSnapshots?: Record<string, CoreTree>
  /** Optional local overrides forwarded when collecting snapshots. */
  overrides?: Record<string, string>
  /** Optional cache directory forwarded when collecting snapshots. */
  cacheDir?: string
  /** Deduplicate identical files across platform targets via `.agentweave-blobs/` (default `true`). */
  dedupe?: boolean
}

export type PackBuildArtifactsResult = {
  archivePath: string
  buildDir: string
  files: number
  bytes: number
  sha256: string
  manifest: BuildManifest
  deduplicated?: PackDeduplicationSummary
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    return (await stat(targetPath)).isFile()
  } catch {
    return false
  }
}

async function resolveBuildDir(fromDir: string): Promise<string> {
  const absFrom = resolve(fromDir)
  if (await fileExists(join(absFrom, BUILD_MANIFEST_FILE))) return absFrom
  if (await fileExists(join(absFrom, 'dist', BUILD_MANIFEST_FILE))) {
    return join(absFrom, 'dist')
  }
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
        entries.push({ path: archiveRel, content, mode: info.mode & 0o777 })
        base64ByRel[targetRel] = content.toString('base64')
      }
    }
  }

  await walk(absDir)
  return { entries, base64ByRel }
}

async function tryCollectRepoSnapshotsForPack(
  buildDir: string,
  manifest: BuildManifest,
  extra?: { overrides?: Record<string, string>; cacheDir?: string },
): Promise<Record<string, CoreTree> | undefined> {
  const repoRoot =
    manifest.outDir && manifest.outDir !== '.'
      ? resolve(
          buildDir,
          ...Array<string>(
            manifest.outDir.split('/').filter(Boolean).length,
          ).fill('..'),
        )
      : buildDir
  if (!(await isDirectory(repoRoot))) return undefined

  const sourceCandidate =
    manifest.sourceDir && manifest.sourceDir !== '.'
      ? resolve(repoRoot, manifest.sourceDir)
      : repoRoot
  const info = await stat(sourceCandidate).catch(() => null)
  if (!info) return undefined

  try {
    const loaded = await loadPluginProjectSources({
      from: repoRoot,
      outDir: manifest.outDir,
      ...(manifest.pluginVersion && { pluginVersion: manifest.pluginVersion }),
      overrides: extra?.overrides,
      cacheDir: extra?.cacheDir,
      skipPrepare: true,
    })
    const snapshots: Record<string, CoreTree> = {}
    for (const src of loaded.sources) {
      snapshots[src.meta.name] = await buildSourceSnapshotTree(src, repoRoot)
    }
    return Object.keys(snapshots).length ? snapshots : undefined
  } catch {
    return undefined
  }
}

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
    for (const entry of entries) entriesByPath.set(entry.path, entry)
    packedTargets++
  }
  if (packedTargets === 0) {
    throw new Error('构建清单中没有可打包的目标构建目录')
  }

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

  const snapshots =
    options.sourceSnapshots ??
    (await tryCollectRepoSnapshotsForPack(buildDir, manifest, {
      overrides: options.overrides,
      cacheDir: options.cacheDir,
    }))
  if (snapshots) {
    for (const [pluginName, tree] of Object.entries(snapshots)) {
      for (const [rel, base64] of Object.entries(tree.files)) {
        const archiveRel = normalizeRelativePath(
          `${SOURCE_SNAPSHOT_DIR}/${pluginName}/${rel}`,
          'sourceSnapshot',
        )
        entriesByPath.set(archiveRel, {
          path: archiveRel,
          content: Buffer.from(base64, 'base64'),
          mode: tree.modes?.[rel] ?? 0o644,
        })
      }
    }
  }

  const rawEntries = [...entriesByPath.values()]
  assertNoReservedArchivePaths(rawEntries)
  const prepared =
    options.dedupe === false
      ? { entries: rawEntries, deduplicated: undefined }
      : deduplicateTarEntries(rawEntries, manifest)
  const gzBuffer = await createTarGzBuffer(prepared.entries)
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
    files: rawEntries.length,
    bytes: gzBuffer.length,
    sha256,
    manifest,
    ...(prepared.deduplicated && { deduplicated: prepared.deduplicated }),
  }
}
