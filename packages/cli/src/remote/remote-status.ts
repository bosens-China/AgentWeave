import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { errorCode } from '../errors.js'
import type { Settings } from '../service/helpers.js'
import {
  disableAutostart,
  enableAutostart,
  getAutostartStatus,
} from './autostart.js'
import { clampPollIntervalSec } from './autostart-templates.js'
import {
  getAheadBehind,
  getCurrentBranch,
  getHeadCommit,
  getOriginUrl,
  hasStoreChanges,
  isGitRepo,
} from './git-client.js'
import {
  clearDaemonStopRequest,
  readRemoteRuntimeState,
  requestDaemonStop,
  updateRemoteRuntimeState,
} from './remote-state.js'
import type {
  RemoteConfig,
  RemoteConfigPatch,
  RemoteConfigUpdateResult,
  RemoteStatusResult,
} from './types.js'

export {
  applyCommitDelta,
  notifyOnce,
  recordConflictState,
} from './remote-delta.js'

export function isPidRunning(pid?: number): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errorCode(error) === 'EPERM'
  }
}

function readProcessCommandLine(pid: number): Promise<string | null> {
  if (process.platform === 'linux') {
    return readFile(`/proc/${pid}/cmdline`, 'utf8')
      .then((raw) => raw.replaceAll('\0', ' ').trim())
      .catch(() => null)
  }
  const cmd =
    process.platform === 'darwin'
      ? { file: 'ps', args: ['-p', String(pid), '-o', 'command='] }
      : {
          file: 'powershell.exe',
          args: [
            '-NoProfile',
            '-NonInteractive',
            '-WindowStyle',
            'Hidden',
            '-Command',
            `(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`,
          ],
        }
  return new Promise((resolve) => {
    const child = spawn(cmd.file, cmd.args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
    let out = ''
    const timer = setTimeout(() => {
      child.kill()
      resolve(null)
    }, 3_000)
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? out.trim() : null)
    })
  })
}

export async function isAgentWeaveDaemonPid(pid?: number): Promise<boolean> {
  if (!pid || !isPidRunning(pid)) return false
  const cmdline = await readProcessCommandLine(pid)
  if (!cmdline) return false
  return (
    /remote\s+watch/iu.test(cmdline) &&
    /agentweave|cli\.(?:m?js|ts)/iu.test(cmdline)
  )
}

export async function stopDaemonGracefully(
  repositoryRoot: string,
  timeoutMs = 8_000,
): Promise<{ wasRunning: boolean; stopped: boolean }> {
  const runtime = await readRemoteRuntimeState(repositoryRoot)
  const pid = runtime.daemonPid
  if (!pid || pid === process.pid || !isPidRunning(pid)) {
    if (pid && !isPidRunning(pid)) {
      await updateRemoteRuntimeState(repositoryRoot, (cur) =>
        cur.daemonPid === pid
          ? { ...cur, daemonPid: undefined, daemonStartedAt: undefined }
          : cur,
      )
    }
    return { wasRunning: false, stopped: true }
  }

  const verified = await isAgentWeaveDaemonPid(pid)
  if (!verified) {
    await updateRemoteRuntimeState(repositoryRoot, (cur) =>
      cur.daemonPid === pid
        ? { ...cur, daemonPid: undefined, daemonStartedAt: undefined }
        : cur,
    )
    return { wasRunning: false, stopped: true }
  }

  await requestDaemonStop(repositoryRoot)
  if (process.platform !== 'win32') {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      // Ignore if already exited.
    }
  }

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isPidRunning(pid)) {
      await clearDaemonStopRequest(repositoryRoot)
      await updateRemoteRuntimeState(repositoryRoot, (cur) =>
        cur.daemonPid === pid
          ? { ...cur, daemonPid: undefined, daemonStartedAt: undefined }
          : cur,
      )
      return { wasRunning: true, stopped: true }
    }
    await new Promise((r) => setTimeout(r, 200))
  }

  await clearDaemonStopRequest(repositoryRoot)
  return { wasRunning: true, stopped: false }
}

export async function readRemoteStatus(params: {
  home: string
  repositoryRoot: string
  readSettings: () => Promise<Settings>
}): Promise<RemoteStatusResult> {
  const [settings, runtime, initialized, autostart] = await Promise.all([
    params.readSettings(),
    readRemoteRuntimeState(params.repositoryRoot),
    isGitRepo(params.repositoryRoot),
    getAutostartStatus({
      home: params.home,
      repositoryRoot: params.repositoryRoot,
    }),
  ])
  const config = settings.remote
  const [branch, head, remoteUrl, dirty, aheadBehind] = initialized
    ? await Promise.all([
        getCurrentBranch(params.repositoryRoot),
        getHeadCommit(params.repositoryRoot),
        getOriginUrl(params.repositoryRoot),
        hasStoreChanges(params.repositoryRoot),
        config?.branch
          ? getAheadBehind(params.repositoryRoot, config.branch)
          : Promise.resolve({}),
      ])
    : [undefined, undefined, undefined, false, {}]

  const running = isPidRunning(runtime.daemonPid)
  return {
    configured: Boolean(config?.enabled),
    ...(config?.enabled ? { config } : {}),
    runtime,
    git: {
      initialized,
      branch,
      head,
      remoteUrl,
      dirty,
      ...aheadBehind,
    },
    daemon: {
      running,
      ...(running
        ? { pid: runtime.daemonPid, startedAt: runtime.daemonStartedAt }
        : {}),
    },
    autostart,
  }
}

export async function updateRemoteConfig(params: {
  home: string
  repositoryRoot: string
  readSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<void>
  patch: RemoteConfigPatch
}): Promise<RemoteConfigUpdateResult> {
  const settings = await params.readSettings()
  const current = settings.remote
  if (!current?.enabled) {
    throw new Error(
      '当前未启用远程 Git 同步，请先运行 agentweave remote init <仓库地址> --apply。',
    )
  }
  const { allowSecrets: _curAllowSecrets, ...currentBase } = current
  const nextAllowSecrets =
    params.patch.allowSecrets !== undefined
      ? params.patch.allowSecrets
      : current.allowSecrets
  const next: RemoteConfig = {
    ...currentBase,
    ...(params.patch.pollIntervalSec !== undefined
      ? { pollIntervalSec: clampPollIntervalSec(params.patch.pollIntervalSec) }
      : {}),
    ...(params.patch.autoPush !== undefined
      ? { autoPush: params.patch.autoPush }
      : {}),
    ...(params.patch.autoDistribute !== undefined
      ? { autoDistribute: params.patch.autoDistribute }
      : {}),
    ...(params.patch.syncDeletes !== undefined
      ? { syncDeletes: params.patch.syncDeletes }
      : {}),
    ...(params.patch.notify !== undefined
      ? { notify: params.patch.notify }
      : {}),
    ...(nextAllowSecrets ? { allowSecrets: true } : {}),
  }
  const changed =
    next.pollIntervalSec !== current.pollIntervalSec ||
    next.autoPush !== current.autoPush ||
    next.autoDistribute !== current.autoDistribute ||
    next.syncDeletes !== current.syncDeletes ||
    next.notify !== current.notify ||
    Boolean(next.allowSecrets) !== Boolean(current.allowSecrets)
  if (changed) {
    await params.saveSettings({ ...settings, remote: next })
  }
  return {
    config: next,
    changed,
    message: changed ? '已更新远程同步配置。' : '远程同步配置无变化。',
  }
}

export async function refreshAutostartIfNeeded(params: {
  home: string
  repositoryRoot: string
  pollIntervalSec: number
}) {
  const status = await getAutostartStatus({
    home: params.home,
    repositoryRoot: params.repositoryRoot,
  })
  if (!status.installed) return undefined
  return enableAutostart({
    home: params.home,
    repositoryRoot: params.repositoryRoot,
    pollIntervalSec: params.pollIntervalSec,
  })
}

export async function disconnectRemote(params: {
  home: string
  repositoryRoot: string
  readSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<void>
}) {
  const settings = await params.readSettings()
  await stopDaemonGracefully(params.repositoryRoot)
  const autostart = await disableAutostart({
    home: params.home,
    repositoryRoot: params.repositoryRoot,
  })
  const { remote: _removed, ...rest } = settings
  await params.saveSettings(rest)
  await updateRemoteRuntimeState(params.repositoryRoot, () => ({
    state: 'idle',
  }))
  return {
    disconnected: true,
    autostart,
    message:
      '已解除远程 Git 同步绑定并关闭开机自启（本地 store/ 内容完整保留）。',
  }
}
