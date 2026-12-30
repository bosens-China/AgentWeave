import { watch, type FSWatcher } from 'node:fs'
import { appendFile, lstat, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { optional } from '../adapters/files.js'
import { errorCode } from '../errors.js'
import type { RemoteService } from './remote-service.js'
import {
  clearDaemonStopRequest,
  hasDaemonStopRequest,
  updateRemoteRuntimeState,
} from './remote-state.js'
import { isAgentWeaveDaemonPid } from './remote-status.js'
import type { RemoteSyncResult } from './types.js'

const MAX_LOG_BYTES = 256 * 1024
const FS_DEBOUNCE_MS = 3_000
const PULL_COOLDOWN_MS = 1_500
const STOP_CHECK_MS = 500

export type WatchDaemonOptions = {
  repositoryRoot: string
  remote: RemoteService
  intervalSec?: number
  once?: boolean
  watchFs?: boolean
  onLog?: (line: string) => void
}

async function appendLog(logPath: string, message: string): Promise<void> {
  try {
    const info = await optional(lstat, logPath)
    if (info && info.size > MAX_LOG_BYTES) {
      await writeFile(logPath, '', 'utf8')
    }
    const line = `[${new Date().toISOString()}] ${message}\n`
    await appendFile(logPath, line, 'utf8')
  } catch {
    // Logging must never crash the daemon.
  }
}

export async function runRemoteWatchDaemon(
  options: WatchDaemonOptions,
): Promise<RemoteSyncResult | { status: 'already-running'; pid: number }> {
  const status = await options.remote.status()
  if (!status.configured || !status.config) {
    throw new Error(
      '当前未启用远程 Git 同步，请先运行 agentweave remote init <仓库地址> --apply。',
    )
  }

  const logPath = join(options.repositoryRoot, 'remote.log')
  const emit = async (msg: string) => {
    await appendLog(logPath, msg)
    options.onLog?.(msg)
  }

  if (
    !options.once &&
    status.daemon.running &&
    status.daemon.pid !== process.pid &&
    (await isAgentWeaveDaemonPid(status.daemon.pid))
  ) {
    const msg = `远程同步守护进程已在运行（PID ${status.daemon.pid}），本次跳过启动。`
    await emit(msg)
    return { status: 'already-running', pid: status.daemon.pid! }
  }

  const intervalSec = Math.max(
    15,
    Math.floor(options.intervalSec ?? status.config.pollIntervalSec ?? 60),
  )

  let inFlight = false
  let dirtyPending = false
  let suppressFsUntil = 0

  async function runTick(trigger: string): Promise<RemoteSyncResult> {
    if (inFlight) {
      if (trigger === 'fs-change') dirtyPending = true
      return {
        status: 'up-to-date',
        pulled: { status: 'up-to-date', changed: false, removedResources: [] },
        message: '上一轮同步尚未结束，已跳过本次触发。',
      }
    }
    inFlight = true
    try {
      const result = await options.remote.sync()
      if (result.status === 'synced') {
        await emit(
          `[${trigger}] 同步完成：pulled=${result.pulled.changed} pushed=${result.pushed?.status === 'pushed'} removed=${result.pulled.removedResources.length}`,
        )
      } else if (result.status === 'conflict') {
        await emit(`[${trigger}] 发现同步冲突：${result.message ?? ''}`)
      } else if (result.status === 'blocked-secrets') {
        await emit(`[${trigger}] 推送因疑似密钥被拦截：${result.message ?? ''}`)
      }
      return result
    } catch (error) {
      const code = errorCode(error)
      const message = error instanceof Error ? error.message : String(error)
      if (code === 'ELOCKED' || /Lock file is already being held/iu.test(message)) {
        await emit(`[${trigger}] 另一条 AgentWeave 命令正在执行，本轮已自动让路。`)
        return {
          status: 'up-to-date',
          pulled: { status: 'up-to-date', changed: false, removedResources: [] },
          message: '锁被其他命令占用，已跳过本轮。',
        }
      }
      await emit(`[${trigger}] 同步检查失败（将自动重试）：${message}`)
      await updateRemoteRuntimeState(options.repositoryRoot, (cur) => ({
        ...cur,
        state: 'error',
        lastCheckedAt: new Date().toISOString(),
        lastError: message,
      }))
      return {
        status: 'error',
        pulled: {
          status: 'error',
          changed: false,
          removedResources: [],
          message,
        },
        message,
      }
    } finally {
      suppressFsUntil = Date.now() + PULL_COOLDOWN_MS
      inFlight = false
      if (dirtyPending) {
        dirtyPending = false
        setTimeout(() => void runTick('fs-pending'), FS_DEBOUNCE_MS)
      }
    }
  }

  if (options.once) {
    return runTick('once')
  }

  await mkdir(options.repositoryRoot, { recursive: true, mode: 0o700 })
  await clearDaemonStopRequest(options.repositoryRoot)
  const startedAt = new Date().toISOString()
  await updateRemoteRuntimeState(options.repositoryRoot, (cur) => ({
    ...cur,
    daemonPid: process.pid,
    daemonStartedAt: startedAt,
  }))
  await emit(`守护进程已启动（PID ${process.pid}，轮询间隔 ${intervalSec}s）`)

  await runTick('startup')

  // Watch repositoryRoot (not store/ directly) so atomic rename swaps on store/
  // neither orphan the watcher inode on macOS/Linux nor trigger EPERM/EBUSY on Windows.
  let fsWatcher: FSWatcher | undefined
  let fsTimer: NodeJS.Timeout | undefined
  const watchFs = options.watchFs ?? true
  if (watchFs) {
    try {
      fsWatcher = watch(options.repositoryRoot, { recursive: true }, (_event, filename) => {
        if (!filename) return
        const normalized = String(filename).replaceAll('\\', '/')
        if (normalized !== 'store' && !normalized.startsWith('store/')) return
        if (Date.now() < suppressFsUntil) return
        if (inFlight) {
          dirtyPending = true
          return
        }
        if (fsTimer) clearTimeout(fsTimer)
        fsTimer = setTimeout(() => {
          void runTick('fs-change')
        }, FS_DEBOUNCE_MS)
      })
      fsWatcher.on('error', () => {
        fsWatcher?.close()
        fsWatcher = undefined
      })
    } catch {
      // Fall back cleanly to Git polling if fs.watch is unavailable.
    }
  }

  let lastLoopAt = Date.now()
  const intervalMs = intervalSec * 1000
  const pollTimer = setInterval(() => {
    const now = Date.now()
    const woke = now - lastLoopAt > intervalMs * 2
    lastLoopAt = now
    void runTick(woke ? 'wake' : 'poll')
  }, intervalMs)

  return new Promise<RemoteSyncResult>((resolvePromise) => {
    let stopping = false
    const shutdown = async (signal: string) => {
      if (stopping) return
      stopping = true
      clearInterval(pollTimer)
      clearInterval(stopCheckTimer)
      if (fsTimer) clearTimeout(fsTimer)
      fsWatcher?.close()
      await emit(`收到 ${signal}，守护进程正常退出。`)
      await clearDaemonStopRequest(options.repositoryRoot)
      await updateRemoteRuntimeState(options.repositoryRoot, (cur) =>
        cur.daemonPid === process.pid
          ? { ...cur, daemonPid: undefined, daemonStartedAt: undefined }
          : cur,
      )
      resolvePromise({
        status: 'up-to-date',
        pulled: { status: 'up-to-date', changed: false, removedResources: [] },
        message: '守护进程已退出。',
      })
    }

    const stopCheckTimer = setInterval(() => {
      void hasDaemonStopRequest(options.repositoryRoot).then((requested) => {
        if (requested) void shutdown('stop-signal')
      })
    }, STOP_CHECK_MS)

    process.once('SIGINT', () => void shutdown('SIGINT'))
    process.once('SIGTERM', () => void shutdown('SIGTERM'))
  })
}
