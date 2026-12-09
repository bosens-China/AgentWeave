import { createHash } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

type FileSnapshot = {
  files: Record<string, Buffer>
  modes: Record<string, number>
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

export async function writeTreeFiles(
  destDir: string,
  snapshot: FileSnapshot,
): Promise<number> {
  const entries = Object.entries(snapshot.files)
  await mkdir(dirname(destDir), { recursive: true })
  const stage = await mkdtemp(join(dirname(destDir), '.agentweave-install-'))
  const stagedDir = join(stage, 'new')
  const backup = join(stage, 'backup')
  let movedOld = false
  let preserveBackup = false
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
      await rename(destDir, backup)
      movedOld = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await rename(stagedDir, destDir)
  } catch (error) {
    if (movedOld) {
      try {
        await rename(backup, destDir)
      } catch {
        preserveBackup = true
        throw new Error(`安装回滚未完成，备份保留在 ${backup}`, {
          cause: error,
        })
      }
    }
    throw error
  } finally {
    if (!preserveBackup)
      await rm(stage, { recursive: true, force: true }).catch(() => {})
  }
  return entries.length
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
