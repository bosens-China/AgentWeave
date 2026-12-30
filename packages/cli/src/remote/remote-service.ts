import { errorCode } from '../errors.js'
import type { Settings } from '../service/helpers.js'
import { enableAutostart } from './autostart.js'
import {
  commitStore,
  ensureManagedGitFiles,
  fetchBranch,
  getHeadCommit,
  hasStoreChanges,
  lsRemoteBranchCommit,
  pointBranchToCommit,
  pushBranch,
  readCommitStoreTree,
  rebaseOnto,
} from './git-client.js'
import { sendNativeNotification, type Notifier } from './notify.js'
import {
  runRemoteInit,
  runRemoteResolve,
  type DistributeCallback,
  type RemoteInitOptions,
  type RemoteResolveOptions,
  type ScanLocalExistingCallback,
} from './remote-init.js'
import {
  readLocalStoreTree,
  readRemoteRuntimeState,
  replaceStoreTree,
  updateRemoteRuntimeState,
} from './remote-state.js'
import {
  applyCommitDelta,
  disconnectRemote,
  notifyOnce,
  readRemoteStatus,
  recordConflictState,
} from './remote-status.js'
import { scanTreeForSecrets } from './secrets.js'
import type {
  RemoteConfig,
  RemotePullResult,
  RemotePushResult,
  RemoteSyncResult,
} from './types.js'

export type PruneResourcesCallback = (resources: string[]) => Promise<number>

export type RemoteServiceDeps = {
  home: string
  repositoryRoot: string
  readSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<void>
  mutate: <T>(fn: () => Promise<T>) => Promise<T>
  distributeAll: DistributeCallback
  pruneResources: PruneResourcesCallback
  scanLocalExisting?: ScanLocalExistingCallback
  notifier?: Notifier
}

export function createRemoteService(deps: RemoteServiceDeps) {
  const notify: Notifier = deps.notifier ?? sendNativeNotification

  async function requireConfig(): Promise<RemoteConfig> {
    const settings = await deps.readSettings()
    if (!settings.remote?.enabled) {
      throw new Error(
        '当前未启用远程 Git 同步，请先运行 agentweave remote init <仓库地址> --apply。',
      )
    }
    return settings.remote
  }

  const recordConflict = (config: RemoteConfig, remoteCommit: string) =>
    recordConflictState({
      repositoryRoot: deps.repositoryRoot,
      config,
      remoteCommit,
      notifier: notify,
    })

  const runDelta = (
    config: RemoteConfig,
    prevCommit: string | undefined,
    newCommit: string | undefined,
    options: { autoDistribute?: boolean; syncDeletes?: boolean; forceDistribute?: boolean } = {},
  ) =>
    applyCommitDelta({
      repositoryRoot: deps.repositoryRoot,
      config,
      prevCommit,
      newCommit,
      distributeAll: deps.distributeAll,
      pruneResources: deps.pruneResources,
      ...options,
    })

  async function pullInternal(options: {
    autoDistribute?: boolean
    syncDeletes?: boolean
    forceFetch?: boolean
    allowSecrets?: boolean
  } = {}): Promise<RemotePullResult> {
    const config = await requireConfig()
    const now = new Date().toISOString()
    const runtime = await readRemoteRuntimeState(deps.repositoryRoot)

    const remoteCommit = await lsRemoteBranchCommit(
      deps.repositoryRoot,
      config.url,
      config.branch,
    )
    if (!remoteCommit) {
      await updateRemoteRuntimeState(deps.repositoryRoot, (cur) => ({
        ...cur,
        lastCheckedAt: now,
      }))
      return {
        status: 'up-to-date',
        changed: false,
        removedResources: [],
        message: '远端分支尚无提交。',
      }
    }

    const head = await getHeadCommit(deps.repositoryRoot)
    if (
      !options.forceFetch &&
      remoteCommit === head &&
      remoteCommit === runtime.lastSyncedCommit &&
      runtime.state !== 'conflict'
    ) {
      await updateRemoteRuntimeState(deps.repositoryRoot, (cur) => ({
        ...cur,
        lastCheckedAt: now,
      }))
      return {
        status: 'up-to-date',
        previousCommit: head,
        commit: head,
        changed: false,
        removedResources: [],
      }
    }

    const dirty = await hasStoreChanges(deps.repositoryRoot)
    const prevCommit = runtime.lastSyncedCommit ?? head
    if (dirty) {
      const allowSecrets = options.allowSecrets ?? config.allowSecrets ?? false
      if (!allowSecrets) {
        const findings = scanTreeForSecrets(await readLocalStoreTree(deps.repositoryRoot))
        if (findings.length > 0) {
          return {
            status: 'error',
            previousCommit: prevCommit,
            commit: head,
            changed: false,
            removedResources: [],
            message: `拉取前检测到本地存在 ${findings.length} 处疑似明文密钥，已中止暂存提交（请改用 \${ENV_VAR} 或传 --allow-secrets）。`,
          }
        }
      }
      await commitStore(deps.repositoryRoot, `sync(store): local changes from ${config.deviceId}`)
    }
    const fetched = await fetchBranch(deps.repositoryRoot, config.branch)
    if (!fetched) {
      return { status: 'up-to-date', previousCommit: prevCommit, commit: head, changed: false, removedResources: [] }
    }

    const currentHead = await getHeadCommit(deps.repositoryRoot)
    if (currentHead) {
      if (currentHead !== fetched) {
        const rebased = await rebaseOnto(deps.repositoryRoot, fetched)
        if (!rebased.ok) {
          const { conflicts, message } = await recordConflict(config, fetched)
          return {
            status: 'conflict',
            previousCommit: prevCommit,
            commit: currentHead,
            changed: false,
            removedResources: [],
            conflicts,
            message,
          }
        }
      }
    } else {
      const remoteTree = await readCommitStoreTree(deps.repositoryRoot, fetched)
      await replaceStoreTree(deps.repositoryRoot, remoteTree)
      await pointBranchToCommit(deps.repositoryRoot, config.branch, fetched)
      await ensureManagedGitFiles(deps.repositoryRoot)
    }

    const newCommit = await getHeadCommit(deps.repositoryRoot)
    const { changed, removedResources, prunedCount, distributed } =
      await runDelta(config, prevCommit, newCommit, {
        autoDistribute: options.autoDistribute,
        syncDeletes: options.syncDeletes,
        forceDistribute: runtime.state === 'conflict',
      })

    const syncedAt = new Date().toISOString()
    await updateRemoteRuntimeState(deps.repositoryRoot, (cur) => ({
      ...cur,
      state: 'idle',
      lastSyncedCommit: newCommit,
      lastCheckedAt: syncedAt,
      lastSyncedAt: changed ? syncedAt : cur.lastSyncedAt,
      conflicts: undefined,
      lastError: undefined,
      lastNotifiedKey: undefined,
    }))

    return {
      status: changed ? 'pulled' : 'up-to-date',
      previousCommit: prevCommit,
      commit: newCommit,
      changed,
      removedResources,
      prunedCount,
      distributed,
    }
  }

  async function pushInternal(options: {
    allowSecrets?: boolean
    message?: string
  } = {}): Promise<RemotePushResult> {
    const config = await requireConfig()
    const allowSecrets = options.allowSecrets ?? config.allowSecrets ?? false
    if (!allowSecrets) {
      const localTree = await readLocalStoreTree(deps.repositoryRoot)
      const findings = scanTreeForSecrets(localTree)
      if (findings.length > 0) {
        const message = `推送前检测到 ${findings.length} 处疑似明文密钥，已中止推送（请改用 \${ENV_VAR} 或传 --allow-secrets）。`
        await notifyOnce({
          repositoryRoot: deps.repositoryRoot,
          notifyKey: `secrets:${findings.map((f) => `${f.path}:${f.location}`).join('|')}`,
          title: 'AgentWeave 推送已拦截',
          message,
          enabled: config.notify,
          notifier: notify,
        })
        return {
          status: 'blocked-secrets',
          secretWarnings: findings,
          message,
        }
      }
    }

    const prevSynced = (await readRemoteRuntimeState(deps.repositoryRoot)).lastSyncedCommit
    const { committed, commit } = await commitStore(
      deps.repositoryRoot,
      options.message ?? `sync(store): update from ${config.deviceId}`,
    )
    const head = commit ?? (await getHeadCommit(deps.repositoryRoot))
    if (!head) {
      return { status: 'up-to-date', message: '中央仓库暂无可提交内容。' }
    }

    const remoteCommit = await lsRemoteBranchCommit(
      deps.repositoryRoot,
      config.url,
      config.branch,
    )
    if (!committed && remoteCommit === head) {
      return { status: 'up-to-date', commit: head }
    }

    let pushRes = await pushBranch(deps.repositoryRoot, config.branch)
    let rebasedRemote = false
    if (!pushRes.ok) {
      const nonFastForward = /non-fast-forward|fetch first|rejected/iu.test(
        pushRes.stderr,
      )
      if (nonFastForward) {
        const fetched = await fetchBranch(deps.repositoryRoot, config.branch)
        if (fetched) {
          const rebased = await rebaseOnto(deps.repositoryRoot, fetched)
          if (!rebased.ok) {
            const { conflicts, message } = await recordConflict(config, fetched)
            return { status: 'conflict', conflicts, message }
          }
          rebasedRemote = true
          pushRes = await pushBranch(deps.repositoryRoot, config.branch)
        }
      }
    }
    if (!pushRes.ok) {
      throw new Error(`推送到远程仓库失败：${pushRes.stderr || '请检查网络与权限'}`)
    }

    const finalCommit = await getHeadCommit(deps.repositoryRoot)
    if (rebasedRemote) {
      await runDelta(config, prevSynced ?? head, finalCommit)
    }

    const now = new Date().toISOString()
    await updateRemoteRuntimeState(deps.repositoryRoot, (cur) => ({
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

    return { status: 'pushed', commit: finalCommit }
  }

  return {
    init: async (options: RemoteInitOptions) => {
      if (!options.apply) return runRemoteInit(deps, options)
      const result = await deps.mutate(() => runRemoteInit(deps, options))
      // Enable autostart AFTER .operation.lock is released so startup tick never hits ELOCKED.
      if (options.autostart) {
        const settings = await deps.readSettings()
        result.autostart = await enableAutostart({
          home: deps.home,
          repositoryRoot: deps.repositoryRoot,
          pollIntervalSec: settings.remote?.pollIntervalSec ?? 60,
        })
      }
      return result
    },
    resolve: (options: RemoteResolveOptions) =>
      options.apply
        ? deps.mutate(() => runRemoteResolve(deps, options))
        : runRemoteResolve(deps, options),
    pull: (options?: { autoDistribute?: boolean; syncDeletes?: boolean }) =>
      deps.mutate(() => pullInternal(options)),
    push: (options?: { allowSecrets?: boolean; message?: string }) =>
      deps.mutate(() => pushInternal(options)),
    sync: (options?: {
      autoDistribute?: boolean
      syncDeletes?: boolean
      allowSecrets?: boolean
    }): Promise<RemoteSyncResult> =>
      deps.mutate(async () => {
        const pulled = await pullInternal(options)
        if (pulled.status === 'conflict') return { status: 'conflict', pulled, message: pulled.message }
        const pushed = await pushInternal({ allowSecrets: options?.allowSecrets })
        if (pushed.status === 'blocked-secrets' || pushed.status === 'conflict') {
          return { status: pushed.status, pulled, pushed, message: pushed.message }
        }
        return {
          status: pulled.changed || pushed.status === 'pushed' ? 'synced' : 'up-to-date',
          pulled,
          pushed,
        }
      }),
    async triggerAutoPush(reason: string): Promise<RemotePushResult | undefined> {
      const settings = await deps.readSettings()
      if (!settings.remote?.enabled || !settings.remote.autoPush) return undefined
      try {
        return await deps.mutate(() =>
          pushInternal({ message: `sync(store): ${reason} (${settings.remote!.deviceId})` }),
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (errorCode(error) !== 'ELOCKED') {
          await updateRemoteRuntimeState(deps.repositoryRoot, (cur) => ({
            ...cur,
            state: 'error',
            lastError: `自动推送失败：${message}`,
          }))
        }
        return { status: 'skipped', message: `自动推送失败（下次同步将重试）：${message}` }
      }
    },
    status: () =>
      readRemoteStatus({
        home: deps.home,
        repositoryRoot: deps.repositoryRoot,
        readSettings: deps.readSettings,
      }),
    disconnect: () =>
      deps.mutate(() =>
        disconnectRemote({
          home: deps.home,
          repositoryRoot: deps.repositoryRoot,
          readSettings: deps.readSettings,
          saveSettings: deps.saveSettings,
        }),
      ),
  }
}

export type RemoteService = ReturnType<typeof createRemoteService>
