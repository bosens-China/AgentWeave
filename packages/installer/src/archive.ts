import { SOURCE_SNAPSHOT_DIR } from '@agentweave/protocol'
import { parseTarGzBuffer } from '@agentweave/protocol/node'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'

const SOURCE_SNAPSHOT_PREFIX = `${SOURCE_SNAPSHOT_DIR}/`

export type ExtractTarGzOptions = {
  pathFilter?: (cleanedPath: string) => boolean
}

export function isInstallerExtractablePath(cleanedPath: string): boolean {
  return (
    cleanedPath !== SOURCE_SNAPSHOT_DIR &&
    !cleanedPath.startsWith(SOURCE_SNAPSHOT_PREFIX)
  )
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
  options?: ExtractTarGzOptions,
): Promise<{ filesExtracted: number; bytesExtracted: number }> {
  const { entries, fileCount, totalBytes } = await parseTarGzBuffer(gzBuffer, {
    label: '压缩包',
    ...(options?.pathFilter && { pathFilter: options.pathFilter }),
  })

  const absDest = resolve(destDir)
  await mkdir(absDest, { recursive: true })

  for (const entry of entries) {
    if (entry.type === 'dir') {
      const targetDir = resolveContainedPath(absDest, entry.path)
      await mkdir(targetDir, { recursive: true })
      continue
    }
    const targetFile = resolveContainedPath(absDest, entry.path)
    await mkdir(dirname(targetFile), { recursive: true })
    await writeFile(targetFile, entry.content)
    if (process.platform !== 'win32' && (entry.mode & 0o111) !== 0) {
      await chmod(targetFile, entry.mode & 0o777)
    }
  }

  return { filesExtracted: fileCount, bytesExtracted: totalBytes }
}

export async function extractTarGzFile(
  filePath: string,
  destDir: string,
  options?: ExtractTarGzOptions,
): Promise<{ filesExtracted: number; bytesExtracted: number }> {
  const gzBuffer = await readFile(filePath)
  return extractTarGzBuffer(gzBuffer, destDir, options)
}
