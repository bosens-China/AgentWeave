import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import type { BuildManifest } from '@agentweave/protocol'
import type { CoreTree } from '../types.js'
import { BUILD_MANIFEST_FILE } from '../config.js'
import {
  previousMarketplaceFilesOf,
  pruneEmptyParentDirs,
  readExistingBuildManifest,
  safeChildPath,
  writeDirectoryTree,
} from './build-files.js'

type BuildChange = {
  dest: string
  stagePath?: string
  directory?: boolean
}

export async function commitBuild({
  manifest,
  preparedTargets,
  marketAtRoot,
  finalOutDir,
  preparedMarketFiles,
  repoRoot,
}: {
  manifest: BuildManifest
  preparedTargets: Array<{ dir: string; tree: CoreTree }>
  marketAtRoot: boolean
  finalOutDir: string
  preparedMarketFiles: Record<string, string>
  repoRoot: string
}): Promise<BuildManifest> {
  const manifestPath = join(finalOutDir, BUILD_MANIFEST_FILE)
  const previous = await readExistingBuildManifest(finalOutDir)
  const managedPaths = new Map<string, boolean>()
  if (previous) {
    managedPaths.set(manifestPath, false)
    for (const entry of previous.targets) {
      if (typeof entry?.dir !== 'string') continue
      const path = safeChildPath(finalOutDir, entry.dir)
      if (path) managedPaths.set(path, true)
    }
    const oldMarketBase =
      previous.marketplaceLocation === 'root' ? repoRoot : finalOutDir
    for (const rel of previousMarketplaceFilesOf(previous)) {
      const path = safeChildPath(oldMarketBase, rel)
      if (path) managedPaths.set(path, false)
    }
  }

  const marketBase = marketAtRoot ? repoRoot : finalOutDir
  const updates: BuildChange[] = [
    ...preparedTargets.map(({ dir }) => ({
      dest: join(finalOutDir, dir),
      stagePath: join('targets', dir),
      directory: true,
    })),
    ...Object.keys(preparedMarketFiles).map((rel) => ({
      dest: join(marketBase, rel),
      stagePath: join('market', rel),
    })),
  ]
  const manifestChange = { dest: manifestPath, stagePath: BUILD_MANIFEST_FILE }
  const updatedPaths = new Set([
    ...updates.map(({ dest }) => dest),
    manifestPath,
  ])
  if (updatedPaths.size !== updates.length + 1) {
    throw new Error('构建产物使用了重复的输出路径')
  }
  const stale = [...managedPaths]
    .filter(([dest]) => !updatedPaths.has(dest))
    .map(([dest, directory]) => ({ dest, directory }))
  const changes: BuildChange[] = [...updates, ...stale, manifestChange]
  const existing = new Set<string>()

  // Check every destination before replacing any file or directory.
  for (const { dest, directory } of changes) {
    const info = await lstat(dest).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
      throw error
    })
    if (!info) continue
    if (
      !managedPaths.has(dest) ||
      (directory ? !info.isDirectory() : !info.isFile())
    ) {
      throw new Error(
        `构建输出与已有文件或目录冲突：${relative(repoRoot, dest)}`,
      )
    }
    existing.add(dest)
  }

  const stage = await mkdtemp(join(repoRoot, '.agentweave-stage-'))
  const backupRoot = join(stage, '__backup')
  const applied: Array<{ dest: string; backup?: string; installed: boolean }> =
    []
  let preserveBackup = false

  try {
    for (const { dir, tree } of preparedTargets) {
      await writeDirectoryTree(join(stage, 'targets', dir), tree)
    }
    for (const [rel, content] of Object.entries(preparedMarketFiles)) {
      const path = join(stage, 'market', rel)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content, 'utf8')
    }
    await writeFile(
      join(stage, BUILD_MANIFEST_FILE),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8',
    )

    for (const { dest, stagePath } of changes) {
      const swap: (typeof applied)[number] = { dest, installed: false }
      if (existing.has(dest)) {
        const backup = join(
          backupRoot,
          stagePath ?? join('stale', relative(repoRoot, dest)),
        )
        await mkdir(dirname(backup), { recursive: true })
        await rename(dest, backup)
        swap.backup = backup
      }
      applied.push(swap)
      if (stagePath) {
        await mkdir(dirname(dest), { recursive: true })
        await rename(join(stage, stagePath), dest)
        swap.installed = true
      }
    }
  } catch (error) {
    for (const { dest, backup, installed } of applied.reverse()) {
      try {
        if (installed) await rm(dest, { recursive: true, force: true })
        if (backup) await rename(backup, dest)
      } catch {
        preserveBackup = true
      }
    }
    if (preserveBackup) {
      throw new Error(`构建回滚未完成，备份保留在 ${backupRoot}`, {
        cause: error,
      })
    }
    throw error
  } finally {
    if (!preserveBackup) {
      await rm(stage, { recursive: true, force: true }).catch(() => {})
    }
  }

  for (const { dest } of stale) {
    await pruneEmptyParentDirs(dirname(dest), repoRoot)
  }
  return manifest
}
