import { appendFile, lstat, writeFile } from 'node:fs/promises'
import { optional } from '../adapters/files.js'
import { errorCode } from '../errors.js'
import {
  isTransientNetworkError,
  type createDaemonBackoff,
} from './daemon-backoff.js'
import type { RemoteService } from './remote-service.js'
import { updateRemoteRuntimeState } from './remote-state.js'
import type { RemoteSyncResult } from './types.js'

const MAX_LOG_BYTES = 256 * 1024

export function noopDaemonResult(message: string): RemoteSyncResult {
  return {
    status: 'up-to-date',
    pulled: { status: 'up-to-date', changed: false, removedResources: [] },
    message,
  }
}

export async function appendDaemonLog(
  logPath: string,
  message: string,
): Promise<void> {
  try {
    const info = await optional(lstat, logPath)
    if (info && info.size > MAX_LOG_BYTES) await writeFile(logPath, '', 'utf8')
    await appendFile(
      logPath,
      `[${new Date().toISOString()}] ${message}\n`,
      'utf8',
    )
  } catch {
    // Logging must never crash the daemon.
  }
}

export async function safeNotifyDaemonFailure(params: {
  remote: RemoteService
  trigger: string
  notifyKey: string
  title: string
  body: string
  emit: (msg: string) => Promise<void>
}): Promise<void> {
  try {
    await params.remote.notifyFailure(
      params.notifyKey,
      params.title,
      params.body,
    )
  } catch (err) {
    await params.emit(
      `[${params.trigger}] 发送失败通知异常：${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

export async function handleDaemonTickError(params: {
  error: unknown
  trigger: string
  repositoryRoot: string
  remote: RemoteService
  backoff: ReturnType<typeof createDaemonBackoff>
  now: number
  emit: (msg: string) => Promise<void>
}): Promise<RemoteSyncResult> {
  const { error, trigger, repositoryRoot, remote, backoff, now, emit } = params
  const code = errorCode(error)
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'ELOCKED' || /Lock file is already being held/iu.test(message)) {
    await emit(`[${trigger}] 另一条 AgentWeave 命令正在执行，本轮已自动让路。`)
    return noopDaemonResult('锁被其他命令占用，已跳过本轮。')
  }
  try {
    await updateRemoteRuntimeState(repositoryRoot, (cur) => ({
      ...cur,
      state: 'error',
      lastCheckedAt: new Date().toISOString(),
      lastError: message,
    }))
  } catch (err) {
    await emit(
      `[${trigger}] 更新运行状态失败：${err instanceof Error ? err.message : String(err)}`,
    )
  }
  if (isTransientNetworkError(message)) {
    const decision = backoff.recordNetworkError(now)
    if (decision.action === 'retry') {
      await emit(
        `[${trigger}] 网络异常，将于约 ${Math.round(decision.delayMs / 60_000) || 1} 分钟后进行第 ${decision.attempt} 次重试：${message}`,
      )
    } else {
      await emit(
        `[${trigger}] 网络重试均失败，已暂停定时轮询（休眠唤醒、锁屏解锁、重启或本地修改后自动恢复）：${message}`,
      )
      if (decision.shouldNotify) {
        await safeNotifyDaemonFailure({
          remote,
          trigger,
          notifyKey: 'daemon-network-suspended',
          title: 'AgentWeave 网络同步暂停',
          body: '连续多次连接远程仓库失败，已暂停后台轮询，将在电脑唤醒、解锁或重启后重试。',
          emit,
        })
      }
    }
  } else {
    const { shouldNotify } = backoff.recordNonRetryable(`fatal:${message}`)
    await emit(`[${trigger}] 同步失败（不再自动重试，等待处理）：${message}`)
    if (shouldNotify) {
      await safeNotifyDaemonFailure({
        remote,
        trigger,
        notifyKey: `daemon-fatal:${message.slice(0, 80)}`,
        title: 'AgentWeave 同步失败',
        body: `${message}（已暂停自动重试；修复认证或冲突后，请运行 agentweave remote sync 或 agentweave remote resolve 恢复同步）`,
        emit,
      })
    }
  }
  return {
    status: 'error',
    pulled: { status: 'error', changed: false, removedResources: [], message },
    message,
  }
}
