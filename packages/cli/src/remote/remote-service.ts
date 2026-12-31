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
  readCommitStoreTree,
  rebaseOnto,
} from './git-client.js'
import { sendNativeNotification, type Notifier } from './notify.js'
import {
  applyCommitDelta,
  notifyOnce,
  recordConflictState,
} from './remote-delta.js'
import {
  runRemoteInit,
  runRemoteResolve,
  type DistributeCallback,
  type RemoteInitOptions,
  type RemoteResolveOptions,
  type ScanLocalExistingCallback,
} from './remote-init.js'
import { runRemotePush } from './remote-push.js'
import {
  readLocalStoreTree,
  readRemoteRuntimeState,
  replaceStoreTree,
  updateRemoteRuntimeState,
} from './remote-state.js'
import {
  disconnectRemote,
  readRemoteStatus,
  refreshAutostartIfNeeded,
  updateRemoteConfig,
} from './remote-status.js'
import { scanTreeForSecrets } from './secrets.js'
import type {
  RemoteConfig,
  RemoteConfigPatch,
  RemotePullResult,
  RemotePushResult,
  RemoteSyncResult,
} from './types.js'

export type PruneResourcesCallback = (
  resources: string[],
  targetIds?: string[],
) => Promise<number>

export type RemoteServiceDeps = {
  home: string
  repositoryRoot: string
  readSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<void>
  mutate: <T>(fn: () => Promise<T>) => Promise<T>
  distributeAll: DistributeCallback
  pruneResources: PruneResourcesCallback
  listDetectedTargetContext?: () => Promise<{
    targetIds: string[]
    sharedConsumerIds: string[]
  }>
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
    options: {
      autoDistribute?: boolean
      syncDeletes?: boolean
      forceDistribute?: boolean
    } = {},
  ) =>
    applyCommitDelta({
      repositoryRoot: deps.repositoryRoot,
      config,
      prevCommit,
      newCommit,
      distributeAll: deps.distributeAll,
      pruneResources: deps.pruneResources,
      listDetectedTargetContext: deps.listDetectedTargetContext,
      notifier: notify,
      ...options,
    })

  async function pullInternal(
    options: {
      autoDistribute?: boolean
      syncDeletes?: boolean
      forceFetch?: boolean
      allowSecrets?: boolean
    } = {},
  ): Promise<RemotePullResult> {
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
        const findings = scanTreeForSecrets(
          await readLocalStoreTree(deps.repositoryRoot),
        )
        if (findings.length > 0) {
          const message = `拉取前检测到本地存在 ${findings.length} 处疑似明文密钥，已中止暂存提交（请改用 \${ENV_VAR} 或传 --allow-secrets）。`
          await updateRemoteRuntimeState(deps.repositoryRoot, (cur) => ({
            ...cur,
            state: 'error',
            lastCheckedAt: now,
            lastError: message,
          }))
          return {
            status: 'error',
            previousCommit: prevCommit,
            commit: head,
            changed: false,
            removedResources: [],
            secretWarnings: findings,
            message,
          }
        }
      }
      await commitStore(
        deps.repositoryRoot,
        `sync(store): local changes from ${config.deviceId}`,
      )
    }
    const fetched = await fetchBranch(deps.repositoryRoot, config.branch)
    if (!fetched) {
      return {
        status: 'up-to-date',
        previousCommit: prevCommit,
        commit: head,
        changed: false,
        removedResources: [],
      }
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
    const { changed, removedResources, prunedCount, distributed, warnings } =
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
      ...(warnings?.length ? { warnings } : {}),
    }
  }

  async function pushInternal(
    options: {
      allowSecrets?: boolean
      message?: string
    } = {},
  ): Promise<RemotePushResult> {
    const config = await requireConfig()
    return runRemotePush({
      repositoryRoot: deps.repositoryRoot,
      config,
      notifier: notify,
      recordConflict,
      runDelta,
      ...options,
    })
  }

  const initDeps = { ...deps, notifier: notify }

  return {
    init: async (options: RemoteInitOptions) => {
      if (!options.apply) return runRemoteInit(initDeps, options)
      const result = await deps.mutate(() => runRemoteInit(initDeps, options))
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
        ? deps.mutate(() => runRemoteResolve(initDeps, options))
        : runRemoteResolve(initDeps, options),
    pull: (options?: {
      autoDistribute?: boolean
      syncDeletes?: boolean
      allowSecrets?: boolean
    }) => deps.mutate(() => pullInternal(options)),
    push: (options?: { allowSecrets?: boolean; message?: string }) =>
      deps.mutate(() => pushInternal(options)),
    sync: (options?: {
      autoDistribute?: boolean
      syncDeletes?: boolean
      allowSecrets?: boolean
    }): Promise<RemoteSyncResult> =>
      deps.mutate(async () => {
        const pulled = await pullInternal(options)
        if (pulled.status === 'conflict' || pulled.status === 'error') {
          return { status: pulled.status, pulled, message: pulled.message }
        }
        const pushed = await pushInternal({
          allowSecrets: options?.allowSecrets,
        })
        if (
          pushed.status === 'blocked-secrets' ||
          pushed.status === 'conflict'
        ) {
          return {
            status: pushed.status,
            pulled,
            pushed,
            message: pushed.message,
          }
        }
        return {
          status:
            pulled.changed || pushed.status === 'pushed'
              ? 'synced'
              : 'up-to-date',
          pulled,
          pushed,
        }
      }),
    updateConfig: async (
      patch: RemoteConfigPatch,
      options: { refreshAutostart?: boolean } = {},
    ) => {
      const res = await deps.mutate(() =>
        updateRemoteConfig({
          home: deps.home,
          repositoryRoot: deps.repositoryRoot,
          readSettings: deps.readSettings,
          saveSettings: deps.saveSettings,
          patch,
        }),
      )
      if (
        options.refreshAutostart !== false &&
        patch.pollIntervalSec !== undefined &&
        res.changed
      ) {
        res.autostart = await refreshAutostartIfNeeded({
          home: deps.home,
          repositoryRoot: deps.repositoryRoot,
          pollIntervalSec: res.config.pollIntervalSec,
        })
      }
      return res
    },
    notifyFailure: async (
      notifyKey: string,
      title: string,
      message: string,
    ) => {
      const settings = await deps.readSettings()
      await notifyOnce({
        repositoryRoot: deps.repositoryRoot,
        notifyKey,
        title,
        message,
        enabled: settings.remote?.notify ?? true,
        notifier: notify,
      })
    },
    async triggerAutoPush(
      reason: string,
    ): Promise<RemotePushResult | undefined> {
      const settings = await deps.readSettings()
      if (!settings.remote?.enabled || !settings.remote.autoPush)
        return undefined
      try {
        return await deps.mutate(() =>
          pushInternal({
            message: `sync(store): ${reason} (${settings.remote!.deviceId})`,
          }),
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
        return {
          status: 'skipped',
          message: `自动推送失败（下次同步将重试）：${message}`,
        }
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
