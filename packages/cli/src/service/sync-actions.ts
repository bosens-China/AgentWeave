import type {
  Api,
  ApiAction,
  SyncPolicyUpdateRequest,
} from '@agentweave/protocol'
import {
  applyPluginCleanup,
  inspectPluginCleanup,
} from '@agentweave/protocol/node'
import { errorMessage } from '../errors.js'
import { applySync, previewSync } from '../adapters/index.js'
import type { createRepository } from '../central/index.js'
import {
  applySyncPolicyUpdate,
  readSyncPolicy,
  writeSyncPolicy,
} from '../central/sync-policy.js'
import { buildBundlePlan, parseSyncArgs, updateSyncBindings } from './bundle.js'
import {
  recordBaselines,
  RequestError,
  requiredString,
  type Settings,
} from './helpers.js'
import {
  reportProgress,
  runProgressStep,
  type ServiceRunOptions,
} from './progress.js'

type SyncActionName =
  | 'set-profile'
  | 'preview-sync'
  | 'apply-sync'
  | 'preview-bundle'
  | 'apply-bundle'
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
  const syncArgs = (body: Record<string, unknown>, emptyAllowed = false) =>
    parseSyncArgs(home, repositoryRoot, body, emptyAllowed)

  const bundlePlan = async (body: Record<string, unknown>) =>
    buildBundlePlan({
      home,
      repositoryRoot,
      repository,
      body,
      baselines: (await readSettings()).baselines,
    })

  return {
    'set-profile': (body) =>
      mutate(async () => {
        const { targetId, kinds } = await syncArgs(body, true)
        const settings = await readSettings()
        const profiles = settings.profiles.filter(
          (profile) => profile.targetId !== targetId,
        )
        if (kinds.length) profiles.push({ targetId, kinds })
        await saveSettings({ ...settings, profiles })
        return profiles
      }),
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
    'preview-bundle': async (body) => (await bundlePlan(body)).result,
    'apply-bundle': (body, options) =>
      mutate(async () => {
        const startedAt = Date.now()
        const plan = await runProgressStep(
          options?.onProgress,
          { phase: 'plan', message: '校验 npm 包分发计划' },
          () => bundlePlan(body),
        )
        if (requiredString(body.revision, '分发预览') !== plan.result.revision)
          throw new RequestError('npm 包或分发目标已变化，请重新预览。', 409)
        if (plan.options && plan.sync) {
          await runProgressStep(
            options?.onProgress,
            {
              phase: 'acquire',
              message: `导入 ${plan.result.packageName} 到中央仓库`,
            },
            async () => {
              await plan.bundle.prepareRuntime()
              await repository.import(plan.candidates, plan.selections)
            },
          )
          try {
            const settings = await readSettings()
            await applySync({
              ...plan.options,
              revision: plan.sync.revision,
              onProgress: options?.onProgress,
              recordBaselines: recordBaselines(settings),
            })
            await saveSettings(settings)
          } catch (error) {
            throw new Error(
              `已导入中央仓库，目标分发失败：${errorMessage(error)}`,
              { cause: error },
            )
          }
        }
        reportProgress(options?.onProgress, {
          phase: 'done',
          status: 'success',
          message: `已完成 ${plan.result.packageName} 分发`,
          durationMs: Date.now() - startedAt,
        })
        return plan.result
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
