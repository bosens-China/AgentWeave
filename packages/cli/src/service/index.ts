import type { Api, ApiAction, Resource } from '@agentweave/protocol'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import lockfile from 'proper-lockfile'
import { errorMessage } from '../errors.js'
import { keyOf, object } from '../adapters/files.js'
import {
  matchesBuiltinMcp,
  readCodexBuiltinMcps,
} from '../adapters/codex-builtin-mcp.js'
import {
  applySync,
  listTargets,
  previewSync,
  scanTargets,
} from '../adapters/index.js'
import {
  deleteExternalAdapter,
  installExternalAdapter,
  loadExternalAdaptersWithDiagnostics,
  readExternalAdapters,
  saveExternalAdapter,
} from '../adapters/external.js'
import {
  installNpmAdapter,
  searchNpmAdapters,
} from '../adapters/npm-adapters.js'
import { readInstructions } from '../adapters/instructions.js'
import { resolveTargets, targetFor } from '../adapters/targets.js'
import { baselineSlot, syncHash } from '../adapters/sync-baseline.js'
import type { SyncBaselines } from '../adapters/types.js'
import { MCP_PROTOCOL_BASELINE } from '../adapters/mcp-format.js'
import { newResource } from '../central/create.js'
import { createRepository } from '../central/index.js'
import { matching } from '../central/resource.js'
import { compareLocalSnapshot } from '../local-snapshot.js'
import { buildBundlePlan, parseSyncArgs } from './bundle.js'
import {
  computeSyncStatuses,
  inboundCandidates,
  readResourceUpdatedAt,
  readSettings as readSettingsFile,
  rememberBinding,
  RequestError,
  requiredString,
  saveSettings as saveSettingsFile,
  selectionsOf,
  stringList,
  type Settings,
} from './helpers.js'
import { createScanHelpers } from './scan.js'
import { createScanActions } from './scan-actions.js'
import { watchRepository } from './watch.js'
import { capabilities, checkUpdate } from './update.js'

export { RequestError }

export function createService({
  home = homedir(),
  root = process.env.AGENTWEAVE_HOME || join(home, 'AgentWeave'),
} = {}) {
  const repositoryRoot = resolve(root)
  const repository = createRepository(repositoryRoot)
  const settingsPath = join(repositoryRoot, 'agentweave-settings.json')

  const readSettings = () => readSettingsFile(settingsPath)
  const saveSettings = (settings: Settings) =>
    saveSettingsFile(repositoryRoot, settingsPath, settings)

  async function mutate<T>(fn: () => Promise<T>): Promise<T> {
    await mkdir(repositoryRoot, { recursive: true, mode: 0o700 })
    const release = await lockfile.lock(repositoryRoot, {
      lockfilePath: join(repositoryRoot, '.operation.lock'),
      retries: { retries: 4, minTimeout: 100, maxTimeout: 400 },
    })
    try {
      return await fn()
    } finally {
      await release()
    }
  }

  const { scan, findScanSource, pluginFiles, scanSource } = createScanHelpers({
    home,
    repositoryRoot,
    listResources: () => repository.list(),
    readSettings,
    saveSettings,
  })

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

  const recordBaselines =
    (settings: Settings) =>
    (updates: Record<string, SyncBaselines[string] | null>) => {
      const baselines = (settings.baselines ??= {})
      for (const [slot, value] of Object.entries(updates)) {
        if (value) baselines[slot] = value
        else delete baselines[slot]
      }
    }

  const actions = {
    capabilities,
    'check-update': checkUpdate,
    async overview(body) {
      const [settings, snapshot, targets, builtinMcps, adapterLoad] =
        await Promise.all([
          readSettings(),
          repository.overview(),
          listTargets({ home, repositoryRoot }),
          readCodexBuiltinMcps(home),
          loadExternalAdaptersWithDiagnostics(repositoryRoot),
        ])
      const resources = snapshot.resources.filter(
        (resource) => !matchesBuiltinMcp(resource, builtinMcps),
      )
      const drift = await Promise.all(
        (body.checkDrift === false ? [] : settings.profiles)
          .filter((p) => targets.some((t) => t.id === p.targetId && t.detected))
          .map(async ({ targetId, kinds }) => {
            try {
              return {
                targetId,
                ...(await previewSync({
                  home,
                  repositoryRoot,
                  targetId,
                  kinds,
                  baselines: settings.baselines,
                  resources: snapshot.resources,
                  builtinMcps,
                })),
              }
            } catch (error) {
              return {
                targetId,
                changes: [],
                warnings: [errorMessage(error)],
                affectedTargets: [],
                revision: null,
              }
            }
          }),
      )
      const workspacePath = join(repositoryRoot, 'store')
      const resourceUpdatedAt = await readResourceUpdatedAt(
        workspacePath,
        resources,
      )
      return {
        initialized: settings.initialized,
        profiles: settings.profiles,
        workspacePath,
        ...snapshot,
        resources,
        resourceUpdatedAt,
        targets: targets.filter((t) => t.detected),
        ...(adapterLoad.diagnostics.length && {
          adapterDiagnostics: adapterLoad.diagnostics,
        }),
        drift,
        mcpProtocolBaseline: MCP_PROTOCOL_BASELINE,
      }
    },
    async 'sync-status'() {
      const [settings, snapshot, targets, builtinMcps] = await Promise.all([
        readSettings(),
        repository.overview(),
        listTargets({ home, repositoryRoot }),
        readCodexBuiltinMcps(home),
      ])
      return computeSyncStatuses({
        home,
        repositoryRoot,
        targets,
        resources: snapshot.resources,
        profiles: settings.profiles,
        baselines: settings.baselines,
        builtinMcps,
      })
    },
    ...createScanActions({
      home,
      repositoryRoot,
      scan,
      findScanSource,
      pluginFiles,
      scanSource,
      mutate,
    }),
    import: (body) =>
      mutate(async () => {
        const targetIds = stringList(body.targetIds, 'Agent', true)
        const selections = selectionsOf(body.selections)
        const settings = await readSettings()
        const scanned = await scanTargets({ home, repositoryRoot, targetIds })
        const { candidates, targets } = scanned
        let result: Resource[] = []
        if (selections.length) {
          const chosen = new Set(selections.map((s) => s.id))
          if (
            candidates.some(
              (c) =>
                chosen.has(c.id) &&
                c.componentAlternatives?.some((id) => chosen.has(id)),
            )
          )
            throw new RequestError(
              '所选资源包含不同版本的同名组件，请选择要保留的版本。',
            )
          const redundant = new Set(
            candidates
              .filter((c) => c.bundledBy?.some((id) => chosen.has(id)))
              .map((c) => c.id),
          )
          const selected = selections.filter((s) => !redundant.has(s.id))
          result = await repository.import(
            inboundCandidates(
              candidates,
              await repository.list(),
              settings.bindings ?? [],
              targets,
            ),
            selected,
          )
          for (const item of candidates.filter((c) =>
            selected.some((s) => s.id === c.id),
          )) {
            const stored = matching(result, item.resource)
            if (stored) {
              for (const source of scanned.sources.filter(
                (s) => s.id === item.id,
              )) {
                rememberBinding(
                  settings,
                  { ...item, targetId: source.targetId },
                  keyOf(stored),
                )
                if (source.resourcePath)
                  recordBaselines(settings)({
                    [baselineSlot(
                      source.targetId,
                      item.resource.kind,
                      item.resource.id,
                      source.resourcePath,
                    )]: {
                      local: source.physicalHash ?? syncHash(item.resource),
                      central: syncHash(stored),
                    },
                  })
              }
            }
          }
        }
        const { snapshot } = compareLocalSnapshot(
          settings.localSnapshot,
          scanned,
        )
        await saveSettings({
          ...settings,
          initialized: true,
          localSnapshot: snapshot,
        })
        return result
      }),
    'save-resource': (body) =>
      mutate(() =>
        repository.save(body.resource, {
          replace: body.replace === true,
          fromFile: body.fromFile === true,
          revision:
            body.revision === undefined && body.replace !== true
              ? undefined
              : requiredString(body.revision, '资源版本'),
        }),
      ),
    'create-resource': (body) =>
      mutate(() => repository.save(newResource(body))),
    'delete-resource': (body) =>
      mutate(async () => {
        await repository.remove(requiredString(body.key, '资源标识'))
        return { removed: true as const }
      }),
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
    'apply-sync': (body) =>
      mutate(async () => {
        const args = await syncArgs(body)
        const resources = await repository.list()
        const settings = await readSettings()
        const plan = await applySync({
          ...args,
          baselines: settings.baselines,
          recordBaselines: recordBaselines(settings),
          resources,
          revision: requiredString(body.revision, '同步预览'),
        })
        if (plan.changes.length) {
          const { candidates } = await scanTargets({
            home,
            repositoryRoot,
            targetIds: [args.targetId],
          })
          for (const change of plan.changes) {
            if (change.detail === 'runtime') continue
            if (change.action === 'delete') {
              settings.bindings = settings.bindings?.filter(
                (b) =>
                  !(
                    b.targetId === args.targetId &&
                    b.kind === change.kind &&
                    b.id === change.key.slice(change.kind.length + 1)
                  ),
              )
              continue
            }
            const found = candidates.find(
              (c) => keyOf(c.resource) === change.key,
            )
            if (!found) continue
            const top = resources.find((r) => keyOf(r) === change.key)
            const owner = resources.find((r) =>
              r.components?.some((c) => keyOf(c) === change.key),
            )
            const key =
              args.keys?.find(
                (k) => k === change.key || k.endsWith('/' + change.key),
              ) ?? (top ? change.key : owner && keyOf(owner) + '/' + change.key)
            if (key) rememberBinding(settings, found, key)
          }
        }
        await saveSettings(settings)
        return plan
      }),
    'preview-bundle': async (body) => (await bundlePlan(body)).result,
    'apply-bundle': (body) =>
      mutate(async () => {
        const plan = await bundlePlan(body)
        if (requiredString(body.revision, '分发预览') !== plan.result.revision)
          throw new RequestError('npm 包或分发目标已变化，请重新预览。', 409)
        if (plan.options && plan.sync) {
          await plan.bundle.prepareRuntime()
          await repository.import(plan.candidates, plan.selections)
          try {
            const settings = await readSettings()
            await applySync({
              ...plan.options,
              revision: plan.sync.revision,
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
        return plan.result
      }),
    'preview-github': (body) =>
      repository.previewGithub(requiredString(body.url, 'GitHub 地址')),
    'add-github': (body) =>
      mutate(() =>
        repository.addGithub(
          requiredString(body.url, 'GitHub 地址'),
          selectionsOf(body.selections, true),
          typeof body.revision === 'string' ? body.revision : undefined,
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
      return {
        targetId,
        path: effective?.path ?? target.instructions,
        managed: effective?.managed ?? false,
        content: effective?.resource.text ?? '',
        rawContent: effective?.rawText ?? '',
      }
    },
  } satisfies {
    [A in ApiAction]: (
      body: Record<string, unknown>,
    ) => Promise<Api[A]['response']>
  }

  function run<A extends ApiAction>(
    action: A,
    body?: Record<string, unknown>,
  ): Promise<Api[A]['response']>
  function run(action: string, body?: unknown): Promise<unknown>
  async function run(action: string, body: unknown = {}): Promise<unknown> {
    if (!Object.hasOwn(actions, action))
      throw new RequestError('请求不存在。', 404)
    if (!object(body)) throw new RequestError('请求必须是 JSON 对象。')
    return actions[action as ApiAction](body)
  }

  return {
    run,
    watchChanges: (changed: () => void) =>
      watchRepository(repositoryRoot, changed),
  }
}
