import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, parse, relative, resolve, sep } from 'node:path'

export type SyncFileEntry = {
  content: Buffer
  mode?: number
}

export type InPlaceSyncOptions = {
  preserveRollback?: boolean
  stageRoot?: string
}

export type InPlaceSyncResult = {
  written: number
  warnings: string[]
  busyEmptyDirs: string[]
  rollback?: () => Promise<void>
  cleanupRollback?: () => Promise<void>
}

const DEFAULT_BUSY_RETRY_DELAYS_MS = [50, 120, 250]

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException)?.code
}

export function isBusyFsError(error: unknown): boolean {
  const code = errnoCode(error)
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
}

export function isCrossDeviceError(error: unknown): boolean {
  return errnoCode(error) === 'EXDEV'
}

export function defaultStageRoot(home?: string): string | undefined {
  return home ? join(resolve(home), '.agentweave', 'tmp') : undefined
}

async function canUseExternalStageRoot(
  destPath: string,
  stageRoot: string,
): Promise<boolean> {
  if (process.platform === 'win32') {
    return (
      parse(resolve(destPath)).root.toLowerCase() ===
      parse(resolve(stageRoot)).root.toLowerCase()
    )
  }
  await mkdir(stageRoot, { recursive: true })
  const [rootStat, parentStat] = await Promise.all([
    stat(stageRoot).catch(() => null),
    stat(dirname(destPath)).catch(() => null),
  ])
  if (!rootStat || !parentStat) return false
  return rootStat.dev === parentStat.dev
}

/**
 * 在宿主监控目录之外（优先 ~/.agentweave/tmp）创建临时暂存目录，
 * 避免 Windows 下宿主监听器在 rename 前抢先持有临时目录句柄。
 */
export async function createStageDir(
  destPath: string,
  prefix: string,
  stageRoot?: string,
): Promise<string> {
  const baseDir =
    stageRoot && (await canUseExternalStageRoot(destPath, stageRoot))
      ? stageRoot
      : dirname(destPath)
  await mkdir(baseDir, { recursive: true })
  return mkdtemp(join(baseDir, prefix))
}

/**
 * 对 Windows 杀软或索引器引起的短时目录/文件占用做有限次退避重试。
 */
export async function renameWithBusyRetry(
  from: string,
  to: string,
  options?: { delaysMs?: number[] },
): Promise<void> {
  const delays = options?.delaysMs ?? DEFAULT_BUSY_RETRY_DELAYS_MS
  let attempt = 0
  while (true) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      if (!isBusyFsError(error) || attempt >= delays.length) {
        throw error
      }
      await new Promise((resolveDelay) =>
        setTimeout(resolveDelay, delays[attempt]),
      )
      attempt++
    }
  }
}

export function describeBusyFsError(
  action: string,
  targetPath: string,
  error: unknown,
): Error {
  const { code, syscall, path } = (
    error instanceof Error ? error : {}
  ) as NodeJS.ErrnoException
  const actualPath = path ?? targetPath
  return Object.assign(
    new Error(
      `${action}失败（系统返回 ${code ?? '权限或占用错误'}）。请检查写入权限或退出正在使用该路径的程序后重试：${actualPath}`,
      { cause: error },
    ),
    { code, syscall, path: actualPath },
  )
}

function isIgnoredByproduct(
  rel: string,
  isDir: boolean,
  targetFiles: Map<string, SyncFileEntry>,
): boolean {
  const segments = rel.split('/')
  const name = segments[segments.length - 1]
  if (isDir && name === '__pycache__') {
    const prefix = `${rel}/`
    for (const key of targetFiles.keys()) {
      if (key.startsWith(prefix)) return false
    }
    return true
  }
  if (!isDir && name === '.DS_Store') {
    return !targetFiles.has(rel)
  }
  return false
}

async function scanExistingFiles(
  root: string,
  targetFiles: Map<string, SyncFileEntry>,
): Promise<Map<string, Buffer>> {
  const existing = new Map<string, Buffer>()
  async function visit(dir: string): Promise<void> {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const fullPath = join(dir, item.name)
      const rel = relative(root, fullPath).split(sep).join('/')
      if (item.isSymbolicLink()) {
        throw new Error(`插件目录内存在未核验的符号链接：${fullPath}`)
      }
      if (item.isDirectory()) {
        if (isIgnoredByproduct(rel, true, targetFiles)) continue
        await visit(fullPath)
        continue
      }
      if (item.isFile()) {
        if (isIgnoredByproduct(rel, false, targetFiles)) continue
        existing.set(rel, await readFile(fullPath))
      }
    }
  }
  await visit(root)
  return existing
}

async function pruneEmptyDirs(
  root: string,
  dir: string,
  warnings: string[],
  busyEmptyDirs: string[],
  targetFiles: Map<string, SyncFileEntry>,
): Promise<boolean> {
  let entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const child = join(dir, entry.name)
      const rel = relative(root, child).split(sep).join('/')
      if (isIgnoredByproduct(rel, true, targetFiles)) continue
      await pruneEmptyDirs(root, child, warnings, busyEmptyDirs, targetFiles)
    }
  }
  if (dir === root) return false
  entries = await readdir(dir, { withFileTypes: true })
  if (entries.length > 0) return false
  try {
    await rmdir(dir)
    return true
  } catch (error) {
    const code = errnoCode(error)
    if (code === 'ENOENT') return true
    if (isBusyFsError(error) || code === 'ENOTEMPTY') {
      busyEmptyDirs.push(dir)
      warnings.push(`空目录暂被占用未删除，可稍后通过清理命令移除：${dir}`)
      return false
    }
    throw error
  }
}

async function clearConflictingEmptyDir(destFile: string): Promise<void> {
  const info = await lstat(destFile).catch(() => null)
  if (!info?.isDirectory()) return
  await rm(destFile, { recursive: true, force: true })
}

/**
 * 原地增量同步普通目录：只增删改变化的文件，不动未变化的子目录，
 * 以绕开 Windows 宿主持有子目录句柄时整目录 rename 报 EPERM 的限制。
 */
export async function syncDirectoryInPlace(
  destDir: string,
  targetFiles: Map<string, SyncFileEntry>,
  options: InPlaceSyncOptions = {},
): Promise<InPlaceSyncResult> {
  const destInfo = await lstat(destDir).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    },
  )
  if (destInfo && (destInfo.isSymbolicLink() || !destInfo.isDirectory())) {
    throw new Error(
      `插件入口为未核验的符号链接或非目录，已保留原路径。请检查：${destDir}`,
    )
  }
  const stage = await createStageDir(
    destDir,
    '.agentweave-inplace-',
    options.stageRoot,
  )
  const backupDir = join(stage, 'backup')
  const backedUp: string[] = []
  const created: string[] = []
  const warnings: string[] = []
  const busyEmptyDirs: string[] = []
  let written = 0
  let keepStage = false
  let createdRoot = false

  async function rollback(): Promise<void> {
    for (const rel of created) {
      await rm(join(destDir, ...rel.split('/')), { force: true }).catch(
        () => {},
      )
    }
    for (const rel of backedUp) {
      const bak = join(backupDir, ...rel.split('/'))
      const target = join(destDir, ...rel.split('/'))
      await mkdir(dirname(target), { recursive: true }).catch(() => {})
      await copyFile(bak, target).catch(() => {})
    }
    if (createdRoot) {
      await rm(destDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async function cleanupRollback(): Promise<void> {
    await rm(stage, { recursive: true, force: true }).catch(() => {})
  }

  try {
    let existing: Map<string, Buffer>
    if (destInfo === null) {
      await mkdir(destDir, { recursive: true })
      createdRoot = true
      existing = new Map<string, Buffer>()
    } else {
      existing = await scanExistingFiles(destDir, targetFiles)
    }
    // 1. 识别需要新增、修改或删除的文件
    const toWrite: Array<[string, SyncFileEntry]> = []
    for (const [rel, entry] of targetFiles) {
      const oldBytes = existing.get(rel)
      const destFile = join(destDir, ...rel.split('/'))
      if (oldBytes) {
        const info = await lstat(destFile)
        const modeSame =
          process.platform === 'win32' ||
          entry.mode === undefined ||
          (info.mode & 0o111) === (entry.mode & 0o111)
        if (oldBytes.equals(entry.content) && modeSame) {
          continue
        }
      }
      toWrite.push([rel, entry])
    }

    const toDelete: string[] = []
    for (const rel of existing.keys()) {
      if (!targetFiles.has(rel)) {
        toDelete.push(rel)
      }
    }

    // 2. 备份即将被覆盖或删除的旧文件
    for (const [rel] of toWrite) {
      if (!existing.has(rel)) continue
      const src = join(destDir, ...rel.split('/'))
      const bak = join(backupDir, ...rel.split('/'))
      await mkdir(dirname(bak), { recursive: true })
      await copyFile(src, bak)
      backedUp.push(rel)
    }
    for (const rel of toDelete) {
      const src = join(destDir, ...rel.split('/'))
      const bak = join(backupDir, ...rel.split('/'))
      await mkdir(dirname(bak), { recursive: true })
      await copyFile(src, bak)
      backedUp.push(rel)
    }

    // 3. 先删除已移除的旧文件（避免旧文件与新目录或旧目录与新文件发生路径类型冲突）
    for (const rel of toDelete) {
      await rm(join(destDir, ...rel.split('/')), { force: true })
    }

    // 4. 写入新文件 / 覆盖变化文件
    for (const [rel, entry] of toWrite) {
      const destFile = join(destDir, ...rel.split('/'))
      await clearConflictingEmptyDir(destFile)
      await mkdir(dirname(destFile), { recursive: true })
      const existed = existing.has(rel)
      await writeFile(destFile, entry.content, { mode: entry.mode ?? 0o644 })
      if (!existed) created.push(rel)
      if (entry.mode !== undefined && process.platform !== 'win32') {
        await chmod(destFile, entry.mode).catch(() => {})
      }
      written++
    }

    // 5. 尝试清理空子目录
    await pruneEmptyDirs(destDir, destDir, warnings, busyEmptyDirs, targetFiles)

    if (options.preserveRollback) {
      keepStage = true
      return { written, warnings, busyEmptyDirs, rollback, cleanupRollback }
    }
    return { written, warnings, busyEmptyDirs }
  } catch (error) {
    await rollback()
    if (isBusyFsError(error)) {
      throw describeBusyFsError(
        '无法原地更新插件目录中的文件（已尝试回滚）',
        destDir,
        error,
      )
    }
    throw error
  } finally {
    if (!keepStage) {
      await cleanupRollback()
    }
  }
}
