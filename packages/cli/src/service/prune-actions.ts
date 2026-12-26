import type { Api, ApiAction, ResourceKind } from '@agentweave/protocol'
import { applyPrune, previewPrune } from '../adapters/prune/index.js'
import type { createRepository } from '../central/index.js'
import { RequestError, requiredString, stringList } from './helpers.js'
import {
  reportProgress,
  runProgressStep,
  type ServiceRunOptions,
} from './progress.js'

const VALID_KINDS = new Set<ResourceKind>([
  'skill',
  'mcp',
  'instructions',
  'plugin',
])

function parsePruneArgs(body: Record<string, unknown>) {
  const targetIds = stringList(body.targetIds, 'Agent', true)
  const rawKinds = stringList(body.kinds, '资源类型', true)
  if (rawKinds?.some((k) => !VALID_KINDS.has(k as ResourceKind))) {
    throw new RequestError(
      '未知的资源类型（可选：skill、mcp、instructions、plugin）。',
    )
  }
  const keys = stringList(body.keys, '资源标识', true)
  return {
    ...(targetIds?.length && { targetIds }),
    ...(body.allTargets === true && { allTargets: true }),
    ...(rawKinds?.length && { kinds: rawKinds as ResourceKind[] }),
    ...(keys?.length && { keys }),
    ...(body.cleanShared === true && { cleanShared: true }),
  }
}

type PruneActionName = 'preview-prune' | 'apply-prune'

export function createPruneActions({
  home,
  repositoryRoot,
  repository,
  mutate,
}: {
  home: string
  repositoryRoot: string
  repository: ReturnType<typeof createRepository>
  mutate: <T>(fn: () => Promise<T>) => Promise<T>
}) {
  return {
    'preview-prune': async (body) =>
      previewPrune({
        home,
        repositoryRoot,
        resources: await repository.list(),
        ...parsePruneArgs(body),
      }),
    'apply-prune': (body, options) =>
      mutate(async () => {
        const startedAt = Date.now()
        const args = parsePruneArgs(body)
        const revision = requiredString(body.revision, '清理预览')
        const resources = await repository.list()
        const result = await runProgressStep(
          options?.onProgress,
          {
            phase: 'cleanup',
            message: '清理不在中央仓库中的冗余项',
            successMessage: (outcome) =>
              `清理完成（已删除 ${outcome.removed.length} 项${outcome.failed.length ? `，失败 ${outcome.failed.length} 项` : ''}）`,
          },
          () =>
            applyPrune({
              home,
              repositoryRoot,
              resources,
              ...args,
              revision,
              onProgress: options?.onProgress,
            }),
        )
        reportProgress(options?.onProgress, {
          phase: 'done',
          status: result.failed.length ? 'error' : 'success',
          message: `清理完成（已删除 ${result.removed.length} 项）`,
          durationMs: Date.now() - startedAt,
        })
        return result
      }),
  } satisfies {
    [A in Extract<ApiAction, PruneActionName>]: (
      body: Record<string, unknown>,
      options?: ServiceRunOptions,
    ) => Promise<Api[A]['response']>
  }
}
