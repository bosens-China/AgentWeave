import { watch, type FSWatcher } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { clampPollIntervalSec } from './autostart-templates.js'
import {
  createAdaptivePollSchedule,
  createDaemonBackoff,
  DEFAULT_NETWORK_RETRY_DELAYS_MS,
} from './daemon-backoff.js'
import {
  appendDaemonLog,
  handleDaemonTickError,
  noopDaemonResult,
  safeNotifyDaemonFailure,
} from './daemon-runtime.js'
import type { RemoteService } from './remote-service.js'
import {
  clearDaemonStopRequest,
  hasDaemonStopRequest,
  readRemoteRuntimeState,
  updateRemoteRuntimeState,
} from './remote-state.js'
import { isAgentWeaveDaemonPid } from './remote-status.js'
import { isScreenLocked } from './screen-lock.js'
import type { RemoteSyncResult } from './types.js'

export const FS_DEBOUNCE_MS = 60_000
const DEFAULT_HEARTBEAT_MS = 30_000
const PULL_COOLDOWN_MS = 1_500
const STOP_CHECK_MS = 500

export type WatchDaemonOptions = {
  repositoryRoot: string
  remote: RemoteService
  intervalSec?: number
  once?: boolean
  watchFs?: boolean
  fsDebounceMs?: number
  heartbeatMs?: number
  wakeGapMs?: number
  networkRetryDelaysMs?: readonly number[]
  checkScreenLocked?: () => Promise<boolean>
  now?: () => number
  onLog?: (line: string) => void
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
    await appendDaemonLog(logPath, msg)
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
  const heartbeatMs = Math.max(
    10,
    options.heartbeatMs ?? Math.min(DEFAULT_HEARTBEAT_MS, intervalSec * 1000),
  )
  const wakeGapMs = options.wakeGapMs ?? Math.max(heartbeatMs * 2.5, 75_000)
  const nowFn = options.now ?? (() => Date.now())
  const checkLocked = options.checkScreenLocked ?? (() => isScreenLocked())
  const backoff = createDaemonBackoff(
    options.networkRetryDelaysMs ?? DEFAULT_NETWORK_RETRY_DELAYS_MS,
  )
  const adaptive = createAdaptivePollSchedule(
    { baseIntervalMs: intervalSec * 1000 },
    nowFn(),
  )

  let inFlight = false
  let dirtyPending = false
  let dirtyWhileLocked = false
  let screenLocked = false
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
      if (screenLocked) {
        dirtyWhileLocked = true
        return
      }
      void runTick(trigger)
    }, fsDebounceMs)
  }

  async function runTick(trigger: string): Promise<RemoteSyncResult> {
    if (stopping) return noopDaemonResult('守护进程正在退出，已跳过本次触发。')
    if (inFlight) {
      if (trigger === 'fs-change' || trigger === 'fs-pending')
        dirtyPending = true
      return noopDaemonResult('上一轮同步尚未结束，已跳过本次触发。')
    }
    if (trigger === 'poll' && (fsTimer !== undefined || dirtyPending)) {
      return noopDaemonResult('本地文件防抖等待中，已跳过本轮定时轮询。')
    }

    inFlight = true
    let didSyncIo = false
    const startFsSeq = fsEventSeq
    try {
      let autoPush: boolean | undefined
      if (trigger === 'fs-change' || trigger === 'fs-pending') {
        autoPush = (await options.remote.status()).config?.autoPush ?? true
        if (!autoPush) {
          return noopDaemonResult('autoPush 已关闭，跳过本地变动自动推送。')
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
          adaptive.markActivity(nowFn())
          await emit('[poll] 检测到状态已恢复正常，重新开启自动轮询。')
        }
      }

      const guard = backoff.check(trigger, nowFn())
      if (guard.skip) {
        if (trigger === 'poll') adaptive.markIdleTick(nowFn())
        return noopDaemonResult(
          `当前处于退避或暂停状态（${guard.mode}），已跳过本轮触发。`,
        )
      }

      if (autoPush === undefined) {
        autoPush = (await options.remote.status()).config?.autoPush ?? true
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

      const tickNow = nowFn()
      if (result.status === 'synced' || result.status === 'up-to-date') {
        backoff.reset()
        if (
          result.status === 'synced' ||
          trigger === 'wake' ||
          trigger === 'unlock' ||
          trigger === 'startup' ||
          trigger === 'fs-change' ||
          trigger === 'fs-pending'
        ) {
          adaptive.markActivity(tickNow)
          if (result.status === 'synced') {
            await emit(
              `[${trigger}] 同步完成：pulled=${result.pulled.changed} pushed=${result.pushed?.status === 'pushed'} removed=${result.pulled.removedResources.length}`,
            )
          }
        } else {
          const step = adaptive.markIdleTick(tickNow)
          if (step.tierChanged) {
            await emit(
              `[poll] 长时间无变更，自适应轮询已放缓至 ${Math.round(step.intervalMs / 60_000)} 分钟。`,
            )
          }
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
          await safeNotifyDaemonFailure({
            remote: options.remote,
            trigger,
            notifyKey: `daemon-error:${msg.slice(0, 80)}`,
            title: 'AgentWeave 同步失败',
            body: `${msg}（已暂停自动重试；修复认证或冲突后，请运行 agentweave remote sync 或 agentweave remote resolve 恢复同步）`,
            emit,
          })
        }
      }
      return result
    } catch (error) {
      return handleDaemonTickError({
        error,
        trigger,
        repositoryRoot: options.repositoryRoot,
        remote: options.remote,
        backoff,
        now: nowFn(),
        emit,
      })
    } finally {
      if (didSyncIo) suppressFsUntil = nowFn() + PULL_COOLDOWN_MS
      inFlight = false
      if (dirtyPending) {
        dirtyPending = false
        if (!stopping) {
          if (screenLocked) dirtyWhileLocked = true
          else scheduleFsSync('fs-pending')
        }
      }
    }
  }

  if (options.once) return runTick('once')

  await mkdir(options.repositoryRoot, { recursive: true, mode: 0o700 })
  await clearDaemonStopRequest(options.repositoryRoot)
  await updateRemoteRuntimeState(options.repositoryRoot, (cur) => ({
    ...cur,
    daemonPid: process.pid,
    daemonStartedAt: new Date().toISOString(),
  }))
  await emit(
    `守护进程已启动（PID ${process.pid}，自适应轮询基线 ${intervalSec}s，文件防抖 ${Math.round(fsDebounceMs / 1000)}s，锁屏自动暂停）`,
  )

  await runTick('startup')

  // Watch repositoryRoot (not store/ directly) so atomic rename swaps on store/
  // neither orphan the watcher inode on macOS/Linux nor trigger EPERM/EBUSY on Windows.
  let fsWatcher: FSWatcher | undefined
  if (options.watchFs ?? true) {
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
          if (screenLocked) {
            dirtyWhileLocked = true
            return
          }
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

  let lastHeartbeatAt = nowFn()
  let heartbeatBusy = false
  const heartbeatTimer = setInterval(() => {
    if (stopping || heartbeatBusy) return
    heartbeatBusy = true
    void (async () => {
      try {
        const now = nowFn()
        const woke = now - lastHeartbeatAt > wakeGapMs
        lastHeartbeatAt = now
        const locked = await checkLocked().catch(() => false)
        if (stopping) return
        if (locked) {
          if (!screenLocked) {
            screenLocked = true
            if (fsTimer !== undefined || dirtyPending) {
              clearFsTimer()
              dirtyPending = false
              dirtyWhileLocked = true
            }
            await emit('[lock] 检测到屏幕已锁定，暂停后台网络同步。')
          }
          return
        }
        if (screenLocked) {
          screenLocked = false
          const hadLocal = dirtyWhileLocked
          dirtyWhileLocked = false
          adaptive.markActivity(now)
          await emit(
            `[unlock] 检测到屏幕已解锁${hadLocal ? '（含锁屏期间本地变更）' : ''}，立即执行同步。`,
          )
          await runTick('unlock')
          return
        }
        if (woke) {
          adaptive.markActivity(now)
          await emit('[wake] 检测到系统从休眠唤醒，立即执行同步。')
          await runTick('wake')
          return
        }
        const retryDue =
          backoff.mode === 'network-backoff' && !backoff.check('poll', now).skip
        if (retryDue || adaptive.isDue(now)) {
          await runTick('poll')
        }
      } finally {
        heartbeatBusy = false
      }
    })()
  }, heartbeatMs)

  return new Promise<RemoteSyncResult>((resolvePromise) => {
    const onSigint = () => void shutdown('SIGINT')
    const onSigterm = () => void shutdown('SIGTERM')

    const shutdown = async (signal: string) => {
      if (stopping) return
      stopping = true
      clearInterval(heartbeatTimer)
      clearInterval(stopCheckTimer)
      clearFsTimer()
      dirtyPending = false
      dirtyWhileLocked = false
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
      resolvePromise(noopDaemonResult('守护进程已退出。'))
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
