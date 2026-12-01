import type { Api, ApiAction, Resource } from '@agentweave/protocol'
import { mkdir, readFile } from 'node:fs/promises'
import { existsSync, watch } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import lockfile from 'proper-lockfile'
import { errorMessage } from '../errors.js'
import { applyFileOperations, keyOf, object } from '../adapters/files.js'
import {
  applySync,
  listTargets,
  previewSync,
  scanTargets,
} from '../adapters/index.js'
import { baselineSlot, syncHash } from '../adapters/sync-baseline.js'
import type { SyncBaselines } from '../adapters/types.js'
import { MCP_PROTOCOL_BASELINE } from '../adapters/mcp-format.js'
import { patchMcpSource, previewMcpSource } from '../adapters/mcp-source.js'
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

export { RequestError }

const REPO_URL = 'https://github.com/bosens-China/AgentWeave'

function parseSemver(version: string) {
  const cleaned = version.trim().replace(/^v/i, '')
  const [corePart, prePart] = cleaned.split('-', 2)
  const [major = 0, minor = 0, patch = 0] = corePart
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  const pre = prePart ? prePart.split('.').filter(Boolean) : []
  return { major, minor, patch, pre }
}

function compareSemver(a: string, b: string) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (pa.major !== pb.major) return pa.major - pb.major
  if (pa.minor !== pb.minor) return pa.minor - pb.minor
  if (pa.patch !== pb.patch) return pa.patch - pb.patch
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1
  const len = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < len; i += 1) {
    const ai = pa.pre[i]
    const bi = pb.pre[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    if (ai === bi) continue
    const aNum = /^\d+$/.test(ai)
    const bNum = /^\d+$/.test(bi)
    if (aNum && bNum) return Number(ai) - Number(bi)
    if (aNum) return -1
    if (bNum) return 1
    return ai < bi ? -1 : 1
  }
  return 0
}

function safeReleaseUrl(candidate?: string): string {
  const fallback = `${REPO_URL}/releases`
  if (!candidate) return fallback
  return candidate.startsWith(`${REPO_URL}/`) ? candidate : fallback
}

async function readPackageVersion() {
  const pkgUrl = import.meta.url.includes('/dist/')
    ? new URL('../package.json', import.meta.url)
    : new URL('../../package.json', import.meta.url)
  const pkg = JSON.parse(await readFile(pkgUrl, 'utf8'))
  return String(pkg.version)
}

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
    listResources: () => repository.list(),
    readSettings,
    saveSettings,
  })

  const syncArgs = (body: Record<string, unknown>, emptyAllowed = false) =>
    parseSyncArgs(home, body, emptyAllowed)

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
    async capabilities() {
      return {
        version: await readPackageVersion(),
        apiVersions: [1],
        features: ['distribute-npm-bundle'],
      }
    },
    async 'check-update'() {
      const currentVersion = await readPackageVersion()
      const errors: string[] = []
      try {
        const gh = await fetch(
          'https://api.github.com/repos/bosens-China/AgentWeave/releases/latest',
          {
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': `AgentWeave/${currentVersion}`,
            },
            signal: AbortSignal.timeout(5000),
          },
        )
        if (gh.ok) {
          const release = (await gh.json()) as {
            tag_name?: string
            html_url?: string
          }
          const latestVersion = release.tag_name?.replace(/^v/i, '').trim()
          if (latestVersion) {
            return {
              currentVersion,
              latestVersion,
              hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
              releaseUrl: safeReleaseUrl(release.html_url),
            }
          }
        } else {
          errors.push(`GitHub (${gh.status})`)
        }
      } catch (error) {
        errors.push(`GitHub: ${errorMessage(error)}`)
      }

      try {
        const npm = await fetch(
          'https://registry.npmjs.org/agentweave-cli/latest',
          { signal: AbortSignal.timeout(5000) },
        )
        if (npm.ok) {
          const meta = (await npm.json()) as { version?: string }
          const latestVersion = meta.version?.trim()
          if (latestVersion) {
            return {
              currentVersion,
              latestVersion,
              hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
              releaseUrl: `${REPO_URL}/releases`,
            }
          }
        } else {
          errors.push(`npm (${npm.status})`)
        }
      } catch (error) {
        errors.push(`npm: ${errorMessage(error)}`)
      }

      return {
        currentVersion,
        hasUpdate: false,
        releaseUrl: `${REPO_URL}/releases`,
        error: errors.length
          ? `无法获取最新版本信息（${errors.join('；')}）`
          : '无法获取最新版本信息，请检查网络后重试。',
      }
    },
    async overview(body) {
      const [settings, snapshot, targets] = await Promise.all([
        readSettings(),
        repository.overview(),
        listTargets({ home }),
      ])
      const drift = await Promise.all(
        (body.checkDrift === false ? [] : settings.profiles)
          .filter((p) => targets.some((t) => t.id === p.targetId && t.detected))
          .map(async ({ targetId, kinds }) => {
            try {
              return {
                targetId,
                ...(await previewSync({
                  home,
                  targetId,
                  kinds,
                  baselines: settings.baselines,
                  resources: snapshot.resources,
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
      const workspacePath = join(repositoryRoot, 'codex')
      const resourceUpdatedAt = await readResourceUpdatedAt(
        workspacePath,
        snapshot.resources,
      )
      return {
        initialized: settings.initialized,
        profiles: settings.profiles,
        workspacePath,
        ...snapshot,
        resourceUpdatedAt,
        targets: targets.filter((t) => t.detected),
        drift,
        mcpProtocolBaseline: MCP_PROTOCOL_BASELINE,
      }
    },
    async 'sync-status'() {
      const [settings, snapshot, targets] = await Promise.all([
        readSettings(),
        repository.overview(),
        listTargets({ home }),
      ])
      return computeSyncStatuses({
        home,
        targets,
        resources: snapshot.resources,
        profiles: settings.profiles,
        baselines: settings.baselines,
      })
    },
    scan: (body) =>
      body.record === true ? mutate(() => scan(body)) : scan(body),
    'list-scan-files': async (body) => {
      const source = findScanSource(requiredString(body.id, '资源标识'))
      return {
        files: (await pluginFiles(source)).sort((a, b) => a.localeCompare(b)),
      }
    },
    'read-scan-source': async (body) => {
      const source = await scanSource(
        findScanSource(requiredString(body.id, '资源标识')),
        body.path,
      )
      return {
        name:
          source.mcpId !== undefined
            ? `${source.mcpId} · ${basename(source.path)}`
            : source.plugin
              ? String(body.path)
              : basename(source.path),
        content:
          source.mcpId !== undefined && source.snapshot
            ? previewMcpSource(source.snapshot, source.mcpId)
            : source.content,
        revision: source.revision,
        ...(source.binary && { binary: true }),
        ...(source.readOnly && { readOnly: true }),
      }
    },
    'save-scan-source': (body) =>
      mutate(async () => {
        const origin = findScanSource(requiredString(body.id, '资源标识'))
        const current = await scanTargets({
          home,
          targetIds: [origin.targetId],
        })
        const verified = current.sources.find((item) => item.id === origin.id)
        if (!verified) throw new RequestError('资源已变化，请重新扫描。')
        if (verified.readOnly)
          throw new RequestError('内置插件由平台维护，导入原文件只供查看。')
        const source = await scanSource(verified, body.path)
        if (source.revision !== requiredString(body.revision, '文件版本'))
          throw new RequestError('文件已被修改，请重新打开后再保存。')
        if (typeof body.content !== 'string')
          throw new RequestError('文件内容无效。')
        if (source.binary) throw new RequestError('二进制文件不能在此编辑。')
        const text =
          source.mcpId !== undefined && source.snapshot
            ? patchMcpSource(source.snapshot, source.mcpId, body.content)
            : body.content
        await applyFileOperations(home, [
          {
            path: source.path,
            expected: source.expected,
            text,
            mode: source.mode,
          },
        ])
        return scan({}, origin)
      }),
    import: (body) =>
      mutate(async () => {
        const targetIds = stringList(body.targetIds, 'Agent', true)
        const selections = selectionsOf(body.selections)
        const settings = await readSettings()
        const scanned = await scanTargets({ home, targetIds })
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
  async function watchChanges(changed: () => void) {
    await mkdir(repositoryRoot, { recursive: true, mode: 0o700 })
    // Every local mutation holds this lock, including writes from a separate CLI process.
    const lock = '.operation.lock'
    let timer: ReturnType<typeof setTimeout> | undefined
    const watcher = watch(repositoryRoot, (_event, name) => {
      if (
        name !== lock &&
        name !== 'codex' &&
        name !== 'agentweave-settings.json'
      )
        return
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!existsSync(join(repositoryRoot, lock))) changed()
      }, 80)
    })
    return () => {
      watcher.close()
      clearTimeout(timer)
    }
  }
  return { run, watchChanges }
}
