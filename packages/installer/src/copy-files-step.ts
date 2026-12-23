import type { BuildInstallStep } from '@agentweave/protocol'
import type { BigIntStats } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import {
  resolveBuiltinTargetRoot,
  resolveSafeHomePath,
  resolveSafeSubpath,
} from './detect.js'
import { assertDestinationNotSymlink } from './snapshot.js'

type CopyFilesStep = Extract<BuildInstallStep, { type: 'copy-files' }>

const AGENTWEAVE_MARKER_PREFIX = '# managed-by: agentweave:'

function fileIdentity(info: BigIntStats): string {
  return [info.dev, info.ino].join(':')
}

function validateManagedMarker(
  rawMarker: string | undefined,
  pluginName: string,
): string | undefined {
  const marker = rawMarker?.trim()
  if (!marker) return undefined
  if (marker.includes('\n') || marker.includes('\r')) {
    throw new Error(`copy-files.managedMarker 不能包含换行符：${marker}`)
  }
  if (marker.toLowerCase().startsWith(AGENTWEAVE_MARKER_PREFIX)) {
    const owner = marker.slice(AGENTWEAVE_MARKER_PREFIX.length).trim()
    if (!owner || owner.toLowerCase() !== pluginName.toLowerCase()) {
      throw new Error(
        `构建产物中的受管标记「${marker}」与插件名称「${pluginName}」不匹配，已拒绝写入`,
      )
    }
  }
  return marker
}

function firstLineMatchesMarker(raw: string, marker: string): boolean {
  const firstLine = raw
    .replace(/^\uFEFF/u, '')
    .split(/\r?\n/u, 1)[0]
    ?.trim()
  if (!firstLine) return false
  if (firstLine === marker) return true
  if (
    marker.toLowerCase().startsWith(AGENTWEAVE_MARKER_PREFIX) &&
    firstLine.toLowerCase() === marker.toLowerCase()
  ) {
    return true
  }
  return false
}

function assertSafeSingleFilename(name: string): void {
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('\0')
  ) {
    throw new Error(`copy-files 文件名包含非法路径字符：${name}`)
  }
}

export async function executeCopyFilesStep(options: {
  step: CopyFilesStep
  home: string
  pluginName: string
  builtDir: string
  dryRun: boolean
}): Promise<{ paths: string[]; warnings: string[]; filesWritten: number }> {
  const { step, home, pluginName, builtDir, dryRun } = options
  if (!step.from?.trim()) {
    throw new Error('copy-files.from 不能为空')
  }
  const srcDir = resolveSafeSubpath(builtDir, step.from, 'copy-files.from')
  const destDir = await resolveSafeHomePath(
    home,
    step.to,
    pluginName,
    'copy-files.to',
  )
  const marker = validateManagedMarker(step.managedMarker, pluginName)

  const codexAgents =
    destDir === join(await resolveBuiltinTargetRoot('codex', home), 'agents')
  const srcDirInfo = await lstat(srcDir)
  if (srcDirInfo.isSymbolicLink()) {
    throw new Error(`构建产物包含符号链接，出于安全原因拒绝安装：${srcDir}`)
  }
  if (!srcDirInfo.isDirectory()) {
    throw new Error(`copy-files 源路径不是目录：${srcDir}`)
  }

  await assertDestinationNotSymlink(destDir)
  const destDirInfo = await lstat(destDir).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    },
  )
  if (destDirInfo && !destDirInfo.isDirectory()) {
    throw new Error(`copy-files 目标路径已存在且不是目录：${destDir}`)
  }

  const srcEntries = await readdir(srcDir, { withFileTypes: true })
  const sourceFiles: Array<{ name: string; content: Buffer; mode?: number }> =
    []

  for (const entry of srcEntries.sort((a, b) => a.name.localeCompare(b.name))) {
    assertSafeSingleFilename(entry.name)
    const srcFile = resolveSafeSubpath(srcDir, entry.name, 'copy-files.source')
    const info = await lstat(srcFile)
    if (info.isSymbolicLink()) {
      throw new Error(`构建产物包含符号链接，出于安全原因拒绝安装：${srcFile}`)
    }
    if (!info.isFile()) {
      // Single-level regular files only; ignore nested subdirectories.
      continue
    }
    if (codexAgents && !entry.name.endsWith('.toml')) continue
    const content = await readFile(srcFile)
    const mode = (info.mode & 0o111) !== 0 ? info.mode & 0o777 : undefined
    sourceFiles.push({ name: entry.name, content, mode })
  }

  const paths: string[] = []
  const warnings: string[] = []
  let filesWritten = 0
  const expectedNames = new Set(sourceFiles.map((file) => file.name))
  // A case-only update may keep the old spelling in readdir on this volume.
  const retainedFiles = new Set<string>()

  for (const file of sourceFiles) {
    const destFile = resolveSafeSubpath(
      destDir,
      file.name,
      'copy-files.destination',
    )
    const existingInfo = await lstat(destFile, { bigint: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      },
    )

    if (existingInfo) {
      if (existingInfo.isSymbolicLink()) {
        throw new Error(`目标文件为符号链接，出于安全原因拒绝覆盖：${destFile}`)
      }
      if (!existingInfo.isFile()) {
        throw new Error(`目标路径已存在且不是普通文件，无法写入：${destFile}`)
      }
      retainedFiles.add(fileIdentity(existingInfo))
      const existingBytes = await readFile(destFile)
      if (
        marker &&
        !firstLineMatchesMarker(existingBytes.toString('utf8'), marker)
      ) {
        warnings.push(
          `已跳过 ${destFile}：目标文件非当前插件受管（首行未匹配 ${marker}），已保留用户自建文件`,
        )
        continue
      }
      const modeSame =
        process.platform === 'win32' ||
        (Number(existingInfo.mode) & 0o111) === ((file.mode ?? 0) & 0o111)
      paths.push(destFile)
      if (dryRun) {
        filesWritten += 1
        continue
      }
      if (existingBytes.equals(file.content) && modeSame) {
        continue
      }
      await writeFile(destFile, file.content)
      if (file.mode !== undefined) await chmod(destFile, file.mode)
      filesWritten += 1
      continue
    }

    paths.push(destFile)
    if (dryRun) {
      filesWritten += 1
      continue
    }
    await mkdir(destDir, { recursive: true })
    await writeFile(destFile, file.content)
    if (file.mode !== undefined) await chmod(destFile, file.mode)
    filesWritten += 1
  }

  // Upgrade cleanup: remove stale files bearing the same managedMarker that are no longer in the new file list.
  if (marker && destDirInfo?.isDirectory()) {
    const existingEntries = await readdir(destDir, { withFileTypes: true })
    for (const entry of existingEntries.sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (expectedNames.has(entry.name)) continue
      if (codexAgents && !entry.name.endsWith('.toml')) continue
      const candidatePath = join(destDir, entry.name)
      const info = await lstat(candidatePath, { bigint: true }).catch(
        () => null,
      )
      if (!info || info.isSymbolicLink() || !info.isFile()) continue
      if (retainedFiles.has(fileIdentity(info))) continue
      let raw: string
      try {
        raw = await readFile(candidatePath, 'utf8')
      } catch {
        continue
      }
      if (!firstLineMatchesMarker(raw, marker)) continue
      if (!paths.includes(candidatePath)) paths.push(candidatePath)
      if (!dryRun) {
        await rm(candidatePath, { force: true })
      }
    }
  }

  return { paths, warnings, filesWritten }
}
