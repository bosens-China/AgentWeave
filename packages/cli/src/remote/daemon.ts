import { watch, type FSWatcher } from 'node:fs'
import { appendFile, lstat, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { optional } from '../adapters/files.js'
import { errorCode } from '../errors.js'
import { clampPollIntervalSec } from './autostart-templates.js'
import {
  createDaemonBackoff,
  DEFAULT_NETWORK_RETRY_DELAYS_MS,
  isTransientNetworkError,
} from './daemon-backoff.js'
import type { RemoteService } from './remote-service.js'
import {
  clearDaemonStopRequest,
  hasDaemonStopRequest,
  readRemoteRuntimeState,
  updateRemoteRuntimeState,
} from './remote-state.js'
import { isAgentWeaveDaemonPid } from './remote-status.js'
import type { RemoteSyncResult } from './types.js'

const MAX_LOG_BYTES = 256 * 1024
export const FS_DEBOUNCE_MS = 60_000
const PULL_COOLDOWN_MS = 1_500
const STOP_CHECK_MS = 500

function noopResult(message: string): RemoteSyncResult {
  return {
    status: 'up-to-date',
    pulled: { status: 'up-to-date', changed: false, removedResources: [] },
    message,
  }
}

export type WatchDaemonOptions = {
  repositoryRoot: string
  remote: RemoteService
  intervalSec?: number
  once?: boolean
  watchFs?: boolean
  fsDebounceMs?: number
  networkRetryDelaysMs?: readonly number[]
  now?: () => number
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

  const intervalSec = clampPollIntervalSec(
    options.intervalSec ?? status.config.pollIntervalSec ?? 60,
  )
  const fsDebounceMs = Math.max(0, options.fsDebounceMs ?? FS_DEBOUNCE_MS)
  const nowFn = options.now ?? (() => Date.now())
  const backoff = createDaemonBackoff(
    options.networkRetryDelaysMs ?? DEFAULT_NETWORK_RETRY_DELAYS_MS,
  )

  let inFlight = false
  let dirtyPending = false
  let suppressFsUntil = 0
  let fsTimer: NodeJS.Timeout | undefined
  let fsEventSeq = 0
  let stopping = false

  function clearFsTimer() {
    if (fsTimer) {
      clearTimeout(fsTimer)
      fsTimer = undefined
    }
  }

  function scheduleFsSync(trigger: 'fs-change' | 'fs-pending') {
    if (stopping) return
    clearFsTimer()
    fsTimer = setTimeout(() => {
      fsTimer = undefined
      if (stopping) return
      void runTick(trigger)
    }, fsDebounceMs)
  }

  async function safeNotifyFailure(
    trigger: string,
    notifyKey: string,
    title: string,
    body: string,
  ): Promise<void> {
    try {
      await options.remote.notifyFailure(notifyKey, title, body)
    } catch (notifyError) {
      const msg =
        notifyError instanceof Error ? notifyError.message : String(notifyError)
      await emit(`[${trigger}] 发送失败通知异常：${msg}`)
    }
  }

  async function runTick(trigger: string): Promise<RemoteSyncResult> {
    if (stopping) return noopResult('守护进程正在退出，已跳过本次触发。')
    if (inFlight) {
      if (trigger === 'fs-change' || trigger === 'fs-pending') {
        dirtyPending = true
      }
      return noopResult('上一轮同步尚未结束，已跳过本次触发。')
    }
    if (trigger === 'poll' && (fsTimer !== undefined || dirtyPending)) {
      return noopResult('本地文件防抖等待中，已跳过本轮定时轮询。')
    }

    inFlight = true
    let didSyncIo = false
    const startFsSeq = fsEventSeq
    try {
      let autoPush: boolean | undefined
      if (trigger === 'fs-change' || trigger === 'fs-pending') {
        const latestStatus = await options.remote.status()
        autoPush = latestStatus.config?.autoPush ?? true
        if (!autoPush) {
          return noopResult('autoPush 已关闭，跳过本地变动自动推送。')
        }
      }

      if (backoff.mode !== 'normal' && trigger === 'poll') {
        const runtime = await readRemoteRuntimeState(options.repositoryRoot)
        if (
          runtime.state === 'idle' &&
          !runtime.lastError &&
          !runtime.conflicts?.length
        ) {
          backoff.reset()
          await emit('[poll] 检测到状态已恢复正常，重新开启自动轮询。')
        }
      }

      const guard = backoff.check(trigger, nowFn())
      if (guard.skip) {
        return noopResult(
          `当前处于退避或暂停状态（${guard.mode}），已跳过本轮触发。`,
        )
      }

      if (autoPush === undefined) {
        const latestStatus = await options.remote.status()
        autoPush = latestStatus.config?.autoPush ?? true
      }

      didSyncIo = true
      const result: RemoteSyncResult = autoPush
        ? await options.remote.sync()
        : await options.remote.pull().then((pulled) => ({
            status:
              pulled.status === 'conflict' || pulled.status === 'error'
                ? pulled.status
                : pulled.changed
                  ? 'synced'
                  : 'up-to-date',
            pulled,
            message: pulled.message,
          }))

      if (autoPush && fsEventSeq === startFsSeq) {
        clearFsTimer()
        dirtyPending = false
      }

      if (result.status === 'synced' || result.status === 'up-to-date') {
        backoff.reset()
        if (result.status === 'synced') {
          await emit(
            `[${trigger}] 同步完成：pulled=${result.pulled.changed} pushed=${result.pushed?.status === 'pushed'} removed=${result.pulled.removedResources.length}`,
          )
        }
      } else if (
        result.status === 'conflict' ||
        result.status === 'blocked-secrets'
      ) {
        backoff.recordNonRetryable(`${result.status}:${result.message ?? ''}`)
        await emit(
          `[${trigger}] ${result.status === 'conflict' ? '发现同步冲突' : '推送因疑似密钥被拦截'}，已暂停自动重试（处理后请运行 agentweave remote sync 或 remote resolve 恢复）：${result.message ?? ''}`,
        )
      } else if (result.status === 'error') {
        const msg = result.message ?? result.pulled.message ?? '同步失败'
        const { shouldNotify } = backoff.recordNonRetryable(`error:${msg}`)
        await emit(`[${trigger}] 同步受阻，已暂停自动重试：${msg}`)
        if (shouldNotify) {
          await safeNotifyFailure(
            trigger,
            `daemon-error:${msg.slice(0, 80)}`,
            'AgentWeave 同步失败',
            `${msg}（已暂停自动重试；修复认证或冲突后，请运行 agentweave remote sync 或 agentweave remote resolve 恢复同步）`,
          )
        }
      }
      return result
    } catch (error) {
      const code = errorCode(error)
      const message = error instanceof Error ? error.message : String(error)
      if (
        code === 'ELOCKED' ||
        /Lock file is already being held/iu.test(message)
      ) {
        await emit(
          `[${trigger}] 另一条 AgentWeave 命令正在执行，本轮已自动让路。`,
        )
        return noopResult('锁被其他命令占用，已跳过本轮。')
      }
      try {
        await updateRemoteRuntimeState(options.repositoryRoot, (cur) => ({
          ...cur,
          state: 'error',
          lastCheckedAt: new Date().toISOString(),
          lastError: message,
        }))
      } catch (stateError) {
        const stateMsg =
          stateError instanceof Error ? stateError.message : String(stateError)
        await emit(`[${trigger}] 更新运行状态失败：${stateMsg}`)
      }
      if (isTransientNetworkError(message)) {
        const decision = backoff.recordNetworkError(nowFn())
        if (decision.action === 'retry') {
          const mins = Math.round(decision.delayMs / 60_000)
          await emit(
            `[${trigger}] 网络异常，将于约 ${mins || 1} 分钟后进行第 ${decision.attempt} 次重试：${message}`,
          )
        } else {
          await emit(
            `[${trigger}] 网络重试均失败，已暂停定时轮询（休眠唤醒、重启或本地修改后自动恢复）：${message}`,
          )
          if (decision.shouldNotify) {
            await safeNotifyFailure(
              trigger,
              'daemon-network-suspended',
              'AgentWeave 网络同步暂停',
              '连续多次连接远程仓库失败，已暂停后台轮询，将在电脑唤醒或重启后重试。',
            )
          }
        }
      } else {
        const { shouldNotify } = backoff.recordNonRetryable(`fatal:${message}`)
        await emit(
          `[${trigger}] 同步失败（不再自动重试，等待处理）：${message}`,
        )
        if (shouldNotify) {
          await safeNotifyFailure(
            trigger,
            `daemon-fatal:${message.slice(0, 80)}`,
            'AgentWeave 同步失败',
            `${message}（已暂停自动重试；修复认证或冲突后，请运行 agentweave remote sync 或 agentweave remote resolve 恢复同步）`,
          )
        }
      }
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
      if (didSyncIo) {
        suppressFsUntil = nowFn() + PULL_COOLDOWN_MS
      }
      inFlight = false
      if (dirtyPending) {
        dirtyPending = false
        if (!stopping) {
          scheduleFsSync('fs-pending')
        }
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
  await emit(
    `守护进程已启动（PID ${process.pid}，轮询间隔 ${intervalSec}s，文件防抖 ${Math.round(fsDebounceMs / 1000)}s）`,
  )

  await runTick('startup')

  // Watch repositoryRoot (not store/ directly) so atomic rename swaps on store/
  // neither orphan the watcher inode on macOS/Linux nor trigger EPERM/EBUSY on Windows.
  let fsWatcher: FSWatcher | undefined
  const watchFs = options.watchFs ?? true
  if (watchFs) {
    try {
      fsWatcher = watch(
        options.repositoryRoot,
        { recursive: true },
        (_event, filename) => {
          if (stopping || !filename) return
          const normalized = String(filename).replaceAll('\\', '/')
          if (normalized !== 'store' && !normalized.startsWith('store/')) return
          if (inFlight || nowFn() < suppressFsUntil) return
          fsEventSeq += 1
          scheduleFsSync('fs-change')
        },
      )
      fsWatcher.on('error', () => {
        fsWatcher?.close()
        fsWatcher = undefined
      })
    } catch {
      // Fall back cleanly to Git polling if fs.watch is unavailable.
    }
  }

  let lastLoopAt = nowFn()
  const intervalMs = intervalSec * 1000
  const pollTimer = setInterval(() => {
    const now = nowFn()
    const woke = now - lastLoopAt > intervalMs * 2
    lastLoopAt = now
    void runTick(woke ? 'wake' : 'poll')
  }, intervalMs)

  return new Promise<RemoteSyncResult>((resolvePromise) => {
    const onSigint = () => void shutdown('SIGINT')
    const onSigterm = () => void shutdown('SIGTERM')

    const shutdown = async (signal: string) => {
      if (stopping) return
      stopping = true
      clearInterval(pollTimer)
      clearInterval(stopCheckTimer)
      clearFsTimer()
      dirtyPending = false
      fsWatcher?.close()
      process.off('SIGINT', onSigint)
      process.off('SIGTERM', onSigterm)
      await emit(`收到 ${signal}，守护进程正常退出。`)
      try {
        await clearDaemonStopRequest(options.repositoryRoot)
        await updateRemoteRuntimeState(options.repositoryRoot, (cur) =>
          cur.daemonPid === process.pid
            ? { ...cur, daemonPid: undefined, daemonStartedAt: undefined }
            : cur,
        )
      } catch {
        // Ignore shutdown state cleanup errors so the daemon exits cleanly.
      }
      resolvePromise(noopResult('守护进程已退出。'))
    }

    const stopCheckTimer = setInterval(() => {
      void hasDaemonStopRequest(options.repositoryRoot).then((requested) => {
        if (requested) void shutdown('stop-signal')
      })
    }, STOP_CHECK_MS)

    process.once('SIGINT', onSigint)
    process.once('SIGTERM', onSigterm)
  })
}
