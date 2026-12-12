import {
  stripPluginManagedBlocks,
  type Api,
  type ApiAction,
  type CleanInstructionBlockTarget,
  type GithubSourceMode,
  type GithubSourceOptions,
} from '@agentweave/protocol'
import {
  deleteExternalAdapter,
  installExternalAdapter,
  readExternalAdapters,
  saveExternalAdapter,
} from '../adapters/external/external.js'
import {
  installNpmAdapter,
  searchNpmAdapters,
} from '../adapters/external/npm-adapters.js'
import {
  applyCleanInstructionBlocks,
  inspectTargetInstructions,
  previewCleanInstructionBlocks,
} from '../adapters/instructions/inspect.js'
import { readInstructions } from '../adapters/instructions/instructions.js'
import { resolveTargets, targetFor } from '../adapters/targets.js'
import type { createRepository } from '../central/index.js'
import { requiredString, selectionsOf } from './helpers.js'
import { slimCandidateResource } from './payload-slim.js'

type ActionName =
  | 'preview-github'
  | 'add-github'
  | 'check-github'
  | 'preview-github-update'
  | 'sync-github'
  | 'list-adapters'
  | 'save-adapter'
  | 'install-adapter'
  | 'search-npm-adapters'
  | 'install-npm-adapter'
  | 'delete-adapter'
  | 'read-target-instructions'
  | 'inspect-target-instructions'
  | 'preview-clean-instruction-blocks'
  | 'apply-clean-instruction-blocks'

function parseCleanItems(raw: unknown): CleanInstructionBlockTarget[] {
  if (!Array.isArray(raw)) {
    throw new Error('清理项列表 items 必须是数组')
  }
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`items[${index}] 必须是对象`)
    }
    const record = entry as Record<string, unknown>
    return {
      targetId: requiredString(record.targetId, `items[${index}].targetId`),
      path: requiredString(record.path, `items[${index}].path`),
      blockId: requiredString(record.blockId, `items[${index}].blockId`),
    }
  })
}

function githubOptionsFrom(
  body: Record<string, unknown>,
): GithubSourceOptions | undefined {
  const mode: GithubSourceMode | undefined =
    body.mode === 'auto' || body.mode === 'git' || body.mode === 'release'
      ? body.mode
      : undefined
  const ref =
    typeof body.ref === 'string' && body.ref.trim()
      ? body.ref.trim()
      : undefined
  const asset =
    typeof body.asset === 'string' && body.asset.trim()
      ? body.asset.trim()
      : undefined
  const subPath =
    typeof body.subPath === 'string' && body.subPath.trim()
      ? body.subPath.trim()
      : undefined
  return mode || ref || asset || subPath
    ? {
        ...(mode && { mode }),
        ...(ref && { ref }),
        ...(asset && { asset }),
        ...(subPath && { subPath }),
      }
    : undefined
}

export function createSourceActions({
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
    'preview-github': async (body) => {
      const preview = await repository.previewGithub(
        requiredString(body.url, 'GitHub 地址'),
        githubOptionsFrom(body),
      )
      return {
        ...preview,
        candidates: preview.candidates.map((candidate) => ({
          ...candidate,
          resource: slimCandidateResource(candidate.resource),
        })),
      }
    },
    'add-github': (body) =>
      mutate(() =>
        repository.addGithub(
          requiredString(body.url, 'GitHub 地址'),
          selectionsOf(body.selections, true),
          typeof body.revision === 'string' ? body.revision : undefined,
          githubOptionsFrom(body),
        ),
      ),
    'check-github': () => repository.checkGithub(),
    'preview-github-update': (body) =>
      repository.previewGithubUpdate(requiredString(body.id, '来源标识')),
    'sync-github': (body) =>
      mutate(() =>
        repository.syncGithub(
          requiredString(body.id, '来源标识'),
          body.replaceShared === undefined
            ? undefined
            : requiredString(body.replaceShared, '冲突确认'),
          requiredString(body.token, 'GitHub 更新预览'),
        ),
      ),
    'list-adapters': () => readExternalAdapters(repositoryRoot),
    'save-adapter': (body) =>
      mutate(() => saveExternalAdapter(repositoryRoot, body.adapter)),
    'install-adapter': (body) =>
      mutate(() =>
        installExternalAdapter(
          repositoryRoot,
          requiredString(body.from, '适配器路径'),
        ),
      ),
    'search-npm-adapters': (body) =>
      searchNpmAdapters({
        query: typeof body.query === 'string' ? body.query : '',
        source:
          body.source === 'official' ||
          body.source === 'community' ||
          body.source === 'all'
            ? body.source
            : 'all',
        sort:
          body.sort === 'downloads' ||
          body.sort === 'updated' ||
          body.sort === 'relevance'
            ? body.sort
            : 'downloads',
        from: typeof body.from === 'number' ? body.from : 0,
        size: typeof body.size === 'number' ? body.size : 20,
        repositoryRoot,
      }),
    'install-npm-adapter': (body) =>
      mutate(() =>
        installNpmAdapter(
          repositoryRoot,
          requiredString(body.packageName, 'npm 适配器包名'),
        ),
      ),
    'delete-adapter': (body) =>
      mutate(async () => {
        await deleteExternalAdapter(
          repositoryRoot,
          requiredString(body.id, '平台 ID'),
        )
        return { removed: true as const }
      }),
    'read-target-instructions': async (body) => {
      const targetId = requiredString(body.targetId, '目标 Agent')
      const target = targetFor(
        await resolveTargets({ home, repositoryRoot }),
        targetId,
      )
      const { effective } = await readInstructions(target)
      const managed = effective?.managed ?? false
      const rawContent = effective?.rawText ?? ''
      const baseContent = effective?.resource.text ?? ''
      const content = managed
        ? baseContent
        : stripPluginManagedBlocks(baseContent).trim()
      return {
        targetId,
        path: effective?.path ?? target.instructions,
        managed,
        content,
        rawContent,
      }
    },
    'inspect-target-instructions': async (body) => {
      const targetIds = Array.isArray(body.targetIds)
        ? body.targetIds.filter(
            (item): item is string => typeof item === 'string',
          )
        : undefined
      return inspectTargetInstructions({ home, repositoryRoot, targetIds })
    },
    'preview-clean-instruction-blocks': async (body) => {
      const items = parseCleanItems(body.items)
      return previewCleanInstructionBlocks({ home, repositoryRoot, items })
    },
    'apply-clean-instruction-blocks': (body) =>
      mutate(async () => {
        const items = parseCleanItems(body.items)
        return applyCleanInstructionBlocks({ home, repositoryRoot, items })
      }),
  } satisfies {
    [A in Extract<ApiAction, ActionName>]: (
      body: Record<string, unknown>,
    ) => Promise<Api[A]['response']>
  }
}
