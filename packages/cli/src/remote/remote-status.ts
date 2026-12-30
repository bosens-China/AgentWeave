import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { loadExternalAdapters } from '../adapters/external/external.js'
import { errorCode } from '../errors.js'
import type { Settings } from '../service/helpers.js'
import { disableAutostart, getAutostartStatus } from './autostart.js'
import {
  getAheadBehind,
  getCurrentBranch,
  getHeadCommit,
  getMergeBase,
  getOriginUrl,
  hasStoreChanges,
  isGitRepo,
  readCommitStoreTree,
} from './git-client.js'
import { diffRemovedResourceKeys } from './merge.js'
import { compareStoreTrees } from './merge.js'
import type { Notifier } from './notify.js'
import type { DistributeCallback } from './remote-init.js'
import {
  clearDaemonStopRequest,
  readLocalStoreTree,
  readRemoteRuntimeState,
  requestDaemonStop,
  updateRemoteRuntimeState,
} from './remote-state.js'
import type { RemoteConfig, RemotePullResult, RemoteStatusResult } from './types.js'

export async function applyCommitDelta(params: {
  repositoryRoot: string
  config: RemoteConfig
  prevCommit: string | undefined
  newCommit: string | undefined
  distributeAll: DistributeCallback
  pruneResources: (resources: string[]) => Promise<number>
  autoDistribute?: boolean
  syncDeletes?: boolean
  forceDistribute?: boolean
}) {
  let removedResources: string[] = []
  let prunedCount: number | undefined
  const changed = Boolean(params.newCommit && params.newCommit !== params.prevCommit)
  const shouldSyncDeletes = params.syncDeletes ?? params.config.syncDeletes
  if (
    shouldSyncDeletes &&
    params.prevCommit &&
    params.newCommit &&
    params.prevCommit !== params.newCommit
  ) {
    const externalAdapters = await loadExternalAdapters(params.repositoryRoot)
    const [prevTree, nextTree] = await Promise.all([
      readCommitStoreTree(params.repositoryRoot, params.prevCommit),
      readCommitStoreTree(params.repositoryRoot, params.newCommit),
    ])
    removedResources = diffRemovedResourceKeys(prevTree, nextTree, externalAdapters)
    if (removedResources.length > 0) {
      prunedCount = await params.pruneResources(removedResources)
    }
  }
  let distributed: RemotePullResult['distributed']
  const shouldDistribute = params.autoDistribute ?? params.config.autoDistribute
  if (shouldDistribute && (changed || params.forceDistribute)) {
    distributed = await params.distributeAll()
  }
  return { changed, removedResources, prunedCount, distributed }
}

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
  return /remote\s+watch/iu.test(cmdline) && /agentweave|cli\.(?:m?js|ts)/iu.test(cmdline)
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

export async function notifyOnce(params: {
  repositoryRoot: string
  notifyKey: string
  title: string
  message: string
  enabled: boolean
  notifier: Notifier
}): Promise<void> {
  if (!params.enabled) return
  const runtime = await readRemoteRuntimeState(params.repositoryRoot)
  if (runtime.lastNotifiedKey === params.notifyKey) return
  await params.notifier({ title: params.title, message: params.message })
  await updateRemoteRuntimeState(params.repositoryRoot, (cur) => ({
    ...cur,
    lastNotifiedKey: params.notifyKey,
  }))
}

export async function recordConflictState(params: {
  repositoryRoot: string
  config: RemoteConfig
  remoteCommit: string
  notifier: Notifier
}) {
  const externalAdapters = await loadExternalAdapters(params.repositoryRoot)
  const localTree = await readLocalStoreTree(params.repositoryRoot)
  const remoteTree = await readCommitStoreTree(
    params.repositoryRoot,
    params.remoteCommit,
  )
  const mergeBase = await getMergeBase(
    params.repositoryRoot,
    'HEAD',
    params.remoteCommit,
  )
  const baseTree = mergeBase
    ? await readCommitStoreTree(params.repositoryRoot, mergeBase).catch(() => undefined)
    : undefined
  const { conflicts } = compareStoreTrees(
    localTree,
    remoteTree,
    externalAdapters,
    baseTree,
  )
  const now = new Date().toISOString()
  const names = conflicts
    .map((c) => c.key)
    .slice(0, 3)
    .join('、')
  const message = conflicts.length
    ? `同步冲突（${conflicts.length} 项：${names}${conflicts.length > 3 ? ' 等' : ''}），请运行 agentweave remote resolve 处理。`
    : '同步发生 Git 合并冲突，请运行 agentweave remote resolve 处理。'
  await updateRemoteRuntimeState(params.repositoryRoot, (cur) => ({
    ...cur,
    state: 'conflict',
    lastCheckedAt: now,
    lastError: message,
    conflicts,
  }))
  await notifyOnce({
    repositoryRoot: params.repositoryRoot,
    notifyKey: `conflict:${params.remoteCommit}`,
    title: 'AgentWeave 同步冲突',
    message,
    enabled: params.config.notify,
    notifier: params.notifier,
  })
  return { conflicts, message }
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
  await updateRemoteRuntimeState(params.repositoryRoot, () => ({ state: 'idle' }))
  return {
    disconnected: true,
    autostart,
    message: '已解除远程 Git 同步绑定并关闭开机自启（本地 store/ 内容完整保留）。',
  }
}
