import { scanTreeForHostSpecificMcpPaths } from '../adapters/mcp/mcp-compat.js'
import {
  commitStore,
  fetchBranch,
  getHeadCommit,
  lsRemoteBranchCommit,
  pushBranch,
  rebaseOnto,
} from './git-client.js'
import type { Notifier } from './notify.js'
import { notifyOnce } from './remote-delta.js'
import {
  readLocalStoreTree,
  readRemoteRuntimeState,
  updateRemoteRuntimeState,
} from './remote-state.js'
import { scanTreeForSecrets } from './secrets.js'
import type {
  RemoteConfig,
  RemoteConflictItem,
  RemotePushResult,
} from './types.js'

export async function runRemotePush(params: {
  repositoryRoot: string
  config: RemoteConfig
  notifier: Notifier
  recordConflict: (
    config: RemoteConfig,
    remoteCommit: string,
  ) => Promise<{ conflicts: RemoteConflictItem[]; message: string }>
  runDelta: (
    config: RemoteConfig,
    prevCommit: string | undefined,
    newCommit: string | undefined,
  ) => Promise<unknown>
  allowSecrets?: boolean
  message?: string
}): Promise<RemotePushResult> {
  const { repositoryRoot, config, notifier } = params
  const allowSecrets = params.allowSecrets ?? config.allowSecrets ?? false
  const localTree = await readLocalStoreTree(repositoryRoot)
  const crossOsWarnings = scanTreeForHostSpecificMcpPaths(localTree)
  if (!allowSecrets) {
    const findings = scanTreeForSecrets(localTree)
    if (findings.length > 0) {
      const message = `推送前检测到 ${findings.length} 处疑似明文密钥，已中止推送（请改用 \${ENV_VAR} 或传 --allow-secrets）。`
      await updateRemoteRuntimeState(repositoryRoot, (cur) => ({
        ...cur,
        state: 'error',
        lastCheckedAt: new Date().toISOString(),
        lastError: message,
      }))
      await notifyOnce({
        repositoryRoot,
        notifyKey: `secrets:${findings.map((f) => `${f.path}:${f.location}`).join('|')}`,
        title: 'AgentWeave 推送已拦截',
        message,
        enabled: config.notify,
        notifier,
      })
      return {
        status: 'blocked-secrets',
        secretWarnings: findings,
        message,
      }
    }
  }

  const prevSynced = (await readRemoteRuntimeState(repositoryRoot))
    .lastSyncedCommit
  const { committed, commit } = await commitStore(
    repositoryRoot,
    params.message ?? `sync(store): update from ${config.deviceId}`,
  )
  const head = commit ?? (await getHeadCommit(repositoryRoot))
  if (!head) {
    return { status: 'up-to-date', message: '中央仓库暂无可提交内容。' }
  }

  const remoteCommit = await lsRemoteBranchCommit(
    repositoryRoot,
    config.url,
    config.branch,
  )
  if (!committed && remoteCommit === head) {
    return { status: 'up-to-date', commit: head }
  }

  let pushRes = await pushBranch(repositoryRoot, config.branch)
  let rebasedRemote = false
  if (!pushRes.ok) {
    const nonFastForward = /non-fast-forward|fetch first|rejected/iu.test(
      pushRes.stderr,
    )
    if (nonFastForward) {
      const fetched = await fetchBranch(repositoryRoot, config.branch)
      if (fetched) {
        const rebased = await rebaseOnto(repositoryRoot, fetched)
        if (!rebased.ok) {
          const { conflicts, message } = await params.recordConflict(
            config,
            fetched,
          )
          return { status: 'conflict', conflicts, message }
        }
        rebasedRemote = true
        pushRes = await pushBranch(repositoryRoot, config.branch)
      }
    }
  }
  if (!pushRes.ok) {
    throw new Error(
      `推送到远程仓库失败：${pushRes.stderr || '请检查网络与权限'}`,
    )
  }

  const finalCommit = await getHeadCommit(repositoryRoot)
  if (rebasedRemote) {
    await params.runDelta(config, prevSynced ?? head, finalCommit)
  }

  const now = new Date().toISOString()
  await updateRemoteRuntimeState(repositoryRoot, (cur) => ({
    ...cur,
    state: 'idle',
    lastSyncedCommit: finalCommit,
    lastCheckedAt: now,
    lastPushAt: now,
    ...(rebasedRemote ? { lastSyncedAt: now } : {}),
    conflicts: undefined,
    lastError: undefined,
    lastNotifiedKey: undefined,
  }))

  return {
    status: 'pushed',
    commit: finalCommit,
    ...(crossOsWarnings.length ? { crossOsWarnings } : {}),
  }
}
