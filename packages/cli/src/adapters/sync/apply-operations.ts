import {
  copyFile,
  lstat,
  mkdir,
  readlink,
  realpath,
  rm,
  rmdir,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  createStageDir,
  defaultStageRoot,
  describeBusyFsError,
  isBusyFsError,
  isCrossDeviceError,
  recordPendingCleanup,
  renameWithBusyRetry,
  syncDirectoryInPlace,
} from '@agentweave/protocol/node'
import { errorCode, errorMessage } from '../../errors.js'
import {
  assertParents,
  fingerprint,
  optional,
  pathState,
  readTree,
  writeTree,
} from '../files.js'
import type { FileOperation } from '../types.js'

async function removeSymlinkOrJunction(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') return
    if (
      process.platform === 'win32' &&
      (code === 'EPERM' || code === 'EISDIR')
    ) {
      await rmdir(path)
      return
    }
    throw error
  }
}

export async function applyFileOperations(
  home: string,
  operations: FileOperation[],
  options?: {
    warnings?: string[]
    targetId?: string
    targetName?: string
    stageRoot?: string
  },
) {
  const stageRoot = options?.stageRoot ?? defaultStageRoot(home)
  const stages: (FileOperation & {
    directory: string
    before: string
    after: string
    saved?: boolean
    savedCopy?: boolean
    unlinkedSymlink?: { target: string; isDir: boolean }
    moved?: boolean
    rollbackInPlace?: () => Promise<void>
    cleanupInPlace?: () => Promise<void>
  })[] = []
  let preserveRecovery = false

  async function runInPlaceFallback(stage: (typeof stages)[number]) {
    const targetMap = new Map(
      Object.entries(stage.files!).map(([rel, base64]) => [
        rel,
        { content: Buffer.from(base64, 'base64'), mode: stage.modes?.[rel] },
      ]),
    )
    const inPlace = await syncDirectoryInPlace(stage.path, targetMap, {
      preserveRollback: true,
      stageRoot,
    })
    stage.rollbackInPlace = inPlace.rollback
    stage.cleanupInPlace = inPlace.cleanupRollback
    options?.warnings?.push(
      ...inPlace.warnings,
      '插件目录正被占用，已原地增量更新文件；当前会话可能需要重新加载。',
    )
    if (inPlace.busyEmptyDirs.length && options?.targetId) {
      await recordPendingCleanup(
        home,
        inPlace.busyEmptyDirs.map((dir) => ({
          targetId: options.targetId!,
          targetName: options.targetName ?? options.targetId!,
          pluginName: basename(stage.path),
          path: dir,
          reason: 'occupied-empty-dir',
        })),
      )
    }
  }

  try {
    for (const operation of operations) {
      const { path, expected } = operation
      await assertParents(home, path)
      if ((await pathState(path)) !== expected)
        throw new Error(`同步目标已变化，请重新预览：${path}`)
      await mkdir(dirname(path), { recursive: true })
      const directory = await createStageDir(
        path,
        '.agentweave-sync-',
        stageRoot,
      )
      const stage = {
        ...operation,
        directory,
        before: join(directory, 'before'),
        after: join(directory, 'after'),
      }
      stages.push(stage)
      if (operation.files)
        await writeTree(stage.after, operation.files, operation.modes)
      if (typeof operation.text === 'string') {
        await writeFile(stage.after, operation.text, {
          mode: operation.mode ?? 0o600,
        })
      }
    }
    for (const stage of stages) {
      await assertParents(home, stage.path)
      if ((await pathState(stage.path)) !== stage.expected)
        throw new Error(`同步目标已变化，请重新预览：${stage.path}`)
      if (stage.verifyTree) {
        const { files, modes = {} } = await readTree(await realpath(stage.path))
        if (fingerprint({ files, modes }) !== stage.beforeFingerprint)
          throw new Error(`同步目标内容已变化，请重新预览：${stage.path}`)
      }
      let inPlaceDone = false
      if (stage.expected) {
        const existingInfo = await optional(lstat, stage.path)
        if (existingInfo?.isSymbolicLink()) {
          // Only unlink the symlink entry itself; never touch or delete its external target.
          const linkTarget = await readlink(stage.path)
          const targetInfo = await optional(stat, stage.path)
          await removeSymlinkOrJunction(stage.path)
          stage.unlinkedSymlink = {
            target: linkTarget,
            isDir: Boolean(targetInfo?.isDirectory()),
          }
        } else {
          try {
            await renameWithBusyRetry(stage.path, stage.before)
            stage.saved = true
          } catch (error) {
            const isDir = existingInfo?.isDirectory() === true
            if (
              stage.files &&
              isDir &&
              (isBusyFsError(error) || isCrossDeviceError(error))
            ) {
              await runInPlaceFallback(stage)
              inPlaceDone = true
            } else if (
              typeof stage.text === 'string' &&
              !isDir &&
              isCrossDeviceError(error)
            ) {
              await copyFile(stage.path, stage.before)
              stage.savedCopy = true
            } else if (
              !stage.files &&
              stage.text === undefined &&
              stage.deferBusyDelete &&
              isBusyFsError(error)
            ) {
              await recordPendingCleanup(home, [
                { ...stage.deferBusyDelete, path: stage.path },
              ])
              options?.warnings?.push(
                `旧版本目录暂被占用，新版本已生效；稍后可运行 agentweave plugin cleanup 清理：${stage.path}`,
              )
              inPlaceDone = true
            } else if (isBusyFsError(error)) {
              throw describeBusyFsError('替换同步目标', stage.path, error)
            } else {
              throw error
            }
          }
        }
      }
      if (!inPlaceDone && (stage.files || typeof stage.text === 'string')) {
        try {
          await renameWithBusyRetry(stage.after, stage.path)
          stage.moved = true
        } catch (error) {
          if (isBusyFsError(error) || isCrossDeviceError(error)) {
            if (stage.files) {
              await runInPlaceFallback(stage)
            } else {
              try {
                await writeFile(stage.path, stage.text!, {
                  mode: stage.mode ?? 0o600,
                })
                stage.moved = true
              } catch (writeError) {
                if (isBusyFsError(writeError)) {
                  throw describeBusyFsError(
                    '写入同步目标',
                    stage.path,
                    writeError,
                  )
                }
                throw writeError
              }
            }
          } else {
            throw error
          }
        }
      }
    }
  } catch (error) {
    const errors = []
    for (const stage of [...stages].reverse()) {
      try {
        if (stage.rollbackInPlace) await stage.rollbackInPlace()
        if (stage.moved && !stage.savedCopy)
          await rm(stage.path, { recursive: Boolean(stage.files), force: true })
        if (stage.savedCopy) await copyFile(stage.before, stage.path)
        if (stage.saved) await renameWithBusyRetry(stage.before, stage.path)
        if (stage.unlinkedSymlink) {
          await symlink(
            stage.unlinkedSymlink.target,
            stage.path,
            process.platform === 'win32'
              ? stage.unlinkedSymlink.isDir
                ? 'junction'
                : 'file'
              : undefined,
          )
        }
      } catch {
        errors.push(stage.directory)
      }
    }
    if (errors.length) {
      preserveRecovery = true
      throw new Error(
        `${errorMessage(error)}。回退未完全成功，原始文件保留在：${errors.join('、')}`,
        { cause: error },
      )
    }
    throw error
  } finally {
    await Promise.all(
      stages.map((stage) => stage.cleanupInPlace?.().catch(() => {})),
    )
    if (!preserveRecovery) {
      const staleStages: Array<{ path: string; pluginName: string }> = []
      await Promise.all(
        stages.map(async (stage) => {
          const removed = await rm(stage.directory, {
            recursive: true,
            force: true,
          })
            .then(() => true)
            .catch(() => false)
          if (!removed) {
            staleStages.push({
              path: stage.directory,
              pluginName: basename(stage.path),
            })
          }
        }),
      )
      if (staleStages.length) {
        await recordPendingCleanup(
          home,
          staleStages.map((item) => ({
            targetId: options?.targetId ?? 'agentweave',
            targetName:
              options?.targetName ?? options?.targetId ?? 'AgentWeave',
            pluginName: item.pluginName,
            path: item.path,
            reason: 'stale-temp',
          })),
        ).catch(() => {})
      }
    }
  }
}
