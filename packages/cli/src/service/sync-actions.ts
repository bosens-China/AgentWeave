import type {
  Api,
  ApiAction,
  SyncPolicyUpdateRequest,
} from '@agentweave/protocol'
import {
  applyPluginCleanup,
  inspectPluginCleanup,
} from '@agentweave/protocol/node'
import { applySync, previewSync } from '../adapters/index.js'
import type { createRepository } from '../central/index.js'
import {
  applySyncPolicyUpdate,
  readSyncPolicy,
  writeSyncPolicy,
} from '../central/sync-policy.js'
import { parseSyncArgs, updateSyncBindings } from './bundle.js'
import { recordBaselines, requiredString, type Settings } from './helpers.js'
import {
  reportProgress,
  runProgressStep,
  type ServiceRunOptions,
} from './progress.js'

type SyncActionName =
  | 'preview-sync'
  | 'apply-sync'
  | 'inspect-plugin-cleanup'
  | 'apply-plugin-cleanup'
  | 'get-sync-policy'
  | 'update-sync-policy'

export function createSyncActions({
  home,
  repositoryRoot,
  repository,
  readSettings,
  saveSettings,
  mutate,
}: {
  home: string
  repositoryRoot: string
  repository: ReturnType<typeof createRepository>
  readSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<void>
  mutate: <T>(fn: () => Promise<T>) => Promise<T>
}) {
  const syncArgs = (body: Record<string, unknown>) =>
    parseSyncArgs(home, repositoryRoot, body)

  return {
    'preview-sync': async (body) =>
      previewSync({
        ...(await syncArgs(body)),
        baselines: (await readSettings()).baselines,
        resources: await repository.list(),
      }),
    'apply-sync': (body, options) =>
      mutate(async () => {
        const startedAt = Date.now()
        const args = await syncArgs(body)
        const resources = await repository.list()
        const settings = await readSettings()
        const plan = await applySync({
          ...args,
          baselines: settings.baselines,
          recordBaselines: recordBaselines(settings),
          onProgress: options?.onProgress,
          resources,
          revision: requiredString(body.revision, '同步预览'),
        })
        await updateSyncBindings({
          home,
          repositoryRoot,
          targetId: args.targetId,
          keys: args.keys,
          resources,
          plan,
          settings,
        })
        await saveSettings(settings)
        reportProgress(options?.onProgress, {
          phase: 'done',
          status: 'success',
          targetId: args.targetId,
          message: `已完成同步（${plan.changes.length} 项变更）`,
          durationMs: Date.now() - startedAt,
        })
        return plan
      }),
    'inspect-plugin-cleanup': (body) =>
      inspectPluginCleanup({
        home,
        targetIds: Array.isArray(body.targetIds)
          ? (body.targetIds as string[])
          : undefined,
        plugins: Array.isArray(body.plugins)
          ? (body.plugins as string[])
          : undefined,
      }),
    'apply-plugin-cleanup': async (body, options) => {
      const startedAt = Date.now()
      const dryRun = body.dryRun === true
      const result = await runProgressStep(
        options?.onProgress,
        {
          phase: 'cleanup',
          message: dryRun
            ? '检查可清理的插件残留目录'
            : '清理已核实的插件残留目录',
          successMessage: (outcome) =>
            dryRun
              ? `发现 ${outcome.items.length} 项待清理残留`
              : `已清理 ${outcome.cleanedCount} 项插件残留${outcome.busyCount ? `（${outcome.busyCount} 项仍被占用）` : ''}`,
        },
        () =>
          applyPluginCleanup({
            home,
            targetIds: Array.isArray(body.targetIds)
              ? (body.targetIds as string[])
              : undefined,
            plugins: Array.isArray(body.plugins)
              ? (body.plugins as string[])
              : undefined,
            dryRun,
          }),
      )
      reportProgress(options?.onProgress, {
        phase: 'done',
        status: 'success',
        message: dryRun ? '残留检查完成' : '插件残留清理完成',
        durationMs: Date.now() - startedAt,
      })
      return result
    },
    'get-sync-policy': () => readSyncPolicy(repositoryRoot),
    'update-sync-policy': (body) =>
      mutate(async () => {
        const current = await readSyncPolicy(repositoryRoot)
        const next = applySyncPolicyUpdate(
          current,
          body as unknown as SyncPolicyUpdateRequest,
        )
        return writeSyncPolicy(repositoryRoot, next)
      }),
  } satisfies {
    [A in Extract<ApiAction, SyncActionName>]: (
      body: Record<string, unknown>,
      options?: ServiceRunOptions,
    ) => Promise<Api[A]['response']>
  }
}
