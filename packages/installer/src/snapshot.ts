import { createHash } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import {
  createStageDir,
  defaultStageRoot,
  describeBusyFsError,
  isBusyFsError,
  isCrossDeviceError,
  renameWithBusyRetry,
  syncDirectoryInPlace,
} from '@agentweave/protocol/node'

type FileSnapshot = {
  files: Record<string, Buffer>
  modes: Record<string, number>
}

export type WriteTreeOptions = {
  home?: string
  stageRoot?: string
}

export type WriteTreeOutcome = {
  written: number
  usedInPlace: boolean
  warnings: string[]
  busyEmptyDirs: string[]
  staleTempDirs: string[]
}

export async function readLocalTreeSafe(root: string): Promise<FileSnapshot> {
  const absRoot = resolve(root)
  const files: Record<string, Buffer> = {}
  const modes: Record<string, number> = {}

  async function walk(current: string) {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = join(current, entry.name)
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        throw new Error(
          `构建产物包含符号链接，出于安全原因拒绝安装：${fullPath}`,
        )
      }
      if (info.isDirectory()) {
        await walk(fullPath)
      } else if (info.isFile()) {
        const rel = relative(absRoot, fullPath).split(sep).join('/')
        files[rel] = await readFile(fullPath)
        if ((info.mode & 0o111) !== 0) {
          modes[rel] = info.mode & 0o777
        }
      }
    }
  }

  await walk(absRoot)
  return { files, modes }
}

export async function assertDestinationNotSymlink(
  destDir: string,
): Promise<void> {
  const existing = await lstat(destDir).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    },
  )
  if (existing?.isSymbolicLink()) {
    throw new Error(
      `插件入口为未核验的符号链接，已保留原目录。请检查：${destDir}`,
    )
  }
}

export async function writeTreeFilesDetailed(
  destDir: string,
  snapshot: FileSnapshot,
  options: WriteTreeOptions = {},
): Promise<WriteTreeOutcome> {
  const entries = Object.entries(snapshot.files)
  await mkdir(dirname(destDir), { recursive: true })
  const existing = await lstat(destDir).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    },
  )
  if (existing?.isSymbolicLink()) {
    throw new Error(
      `插件入口为未核验的符号链接，已保留原目录。请检查：${destDir}`,
    )
  }
  if (existing?.isDirectory() && (await sameFiles(destDir, snapshot))) {
    return {
      written: 0,
      usedInPlace: false,
      warnings: [],
      busyEmptyDirs: [],
      staleTempDirs: [],
    }
  }
  const stageRoot = options.stageRoot ?? defaultStageRoot(options.home)
  const stage = await createStageDir(destDir, '.agentweave-install-', stageRoot)
  const stagedDir = join(stage, 'new')
  const backup = join(stage, 'backup')
  const targetMap = () =>
    new Map(
      entries.map(([rel, content]) => [
        rel,
        { content, mode: snapshot.modes[rel] },
      ]),
    )
  let movedOld = false
  let preserveBackup = false
  let outcome: WriteTreeOutcome | null = null
  try {
    await mkdir(stagedDir)
    for (const [rel, content] of entries) {
      const fullPath = join(stagedDir, rel)
      await mkdir(dirname(fullPath), { recursive: true })
      await writeFile(fullPath, content)
      const mode = snapshot.modes[rel]
      if (mode !== undefined) await chmod(fullPath, mode)
    }
    try {
      await renameWithBusyRetry(destDir, backup)
      movedOld = true
    } catch (error) {
      if (
        (isBusyFsError(error) || isCrossDeviceError(error)) &&
        existing?.isDirectory()
      ) {
        const inPlace = await syncDirectoryInPlace(destDir, targetMap(), {
          stageRoot,
        })
        outcome = {
          written: inPlace.written,
          usedInPlace: true,
          warnings: inPlace.warnings,
          busyEmptyDirs: inPlace.busyEmptyDirs,
          staleTempDirs: [],
        }
      } else if (isBusyFsError(error)) {
        throw describeBusyFsError(
          '无法替换插件目录（原目录已保留）',
          destDir,
          error,
        )
      } else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }
    if (!outcome) {
      try {
        await renameWithBusyRetry(stagedDir, destDir)
        outcome = {
          written: entries.length,
          usedInPlace: false,
          warnings: [],
          busyEmptyDirs: [],
          staleTempDirs: [],
        }
      } catch (error) {
        if (isBusyFsError(error) || isCrossDeviceError(error)) {
          const inPlace = await syncDirectoryInPlace(destDir, targetMap(), {
            stageRoot,
          })
          movedOld = false
          outcome = {
            written: inPlace.written,
            usedInPlace: true,
            warnings: inPlace.warnings,
            busyEmptyDirs: inPlace.busyEmptyDirs,
            staleTempDirs: [],
          }
        } else {
          throw error
        }
      }
    }
  } catch (error) {
    if (movedOld) {
      try {
        await renameWithBusyRetry(backup, destDir)
      } catch {
        preserveBackup = true
        throw new Error(`安装回滚未完成，原插件备份保留在：${backup}`, {
          cause: error,
        })
      }
    }
    throw error
  } finally {
    if (!preserveBackup) {
      const removed = await rm(stage, { recursive: true, force: true })
        .then(() => true)
        .catch(() => false)
      if (!removed && outcome) {
        outcome.staleTempDirs.push(stage)
      }
    }
  }
  return outcome
}

export async function writeTreeFiles(
  destDir: string,
  snapshot: FileSnapshot,
  options: WriteTreeOptions = {},
): Promise<number> {
  return (await writeTreeFilesDetailed(destDir, snapshot, options)).written
}

function isIgnoredByproduct(
  rel: string,
  isDir: boolean,
  snapshot: FileSnapshot,
): boolean {
  const parts = rel.split('/')
  const name = parts[parts.length - 1]
  if (isDir && name === '__pycache__') {
    const prefix = `${rel}/`
    return !Object.keys(snapshot.files).some((k) => k.startsWith(prefix))
  }
  if (!isDir && name === '.DS_Store') {
    return !Object.hasOwn(snapshot.files, rel)
  }
  return false
}

// 逐个比对，避免为检查是否重复安装而载入整个旧目录。
async function sameFiles(root: string, snapshot: FileSnapshot) {
  let count = 0
  async function visit(dir: string): Promise<boolean> {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, item.name)
      const key = relative(root, p).split(sep).join('/')
      if (item.isSymbolicLink()) {
        throw new Error(`插件目录内存在未核验的符号链接：${p}`)
      }
      if (item.isDirectory()) {
        if (isIgnoredByproduct(key, true, snapshot)) continue
        if (!(await visit(p))) return false
        continue
      }
      if (item.isFile() && isIgnoredByproduct(key, false, snapshot)) continue
      if (!item.isFile() || !Object.hasOwn(snapshot.files, key)) return false
      const info = await lstat(p)
      const modeSame =
        process.platform === 'win32' ||
        (info.mode & 0o111) === ((snapshot.modes[key] ?? 0) & 0o111)
      if (
        !info.isFile() ||
        info.size !== snapshot.files[key].length ||
        !modeSame
      )
        return false
      if (!(await readFile(p)).equals(snapshot.files[key])) return false
      count++
    }
    return true
  }
  return (await visit(root)) && count === Object.keys(snapshot.files).length
}

export function hashSnapshot(snapshot: FileSnapshot): string {
  const hash = createHash('sha256')
  for (const rel of Object.keys(snapshot.files).sort()) {
    hash.update(rel)
    hash.update('\0')
    hash.update(snapshot.files[rel])
    hash.update(String(snapshot.modes[rel] ?? 0))
  }
  return hash.digest('hex')
}

export function computeSnapshotIntegrity(
  files: Record<string, Buffer>,
): string {
  const hash = createHash('sha256')
  for (const rel of Object.keys(files).sort()) {
    hash.update(rel)
    hash.update('\0')
    hash.update(files[rel])
    hash.update('\0')
  }
  return `sha256-${hash.digest('hex')}`
}
