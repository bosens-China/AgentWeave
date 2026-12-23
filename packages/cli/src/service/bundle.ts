import type {
  BundlePlan,
  Resource,
  ResourceKind,
  SyncPlan,
} from '@agentweave/protocol'
import type { SyncBaselines } from '../adapters/types.js'
import { fingerprint, keyOf } from '../adapters/files.js'
import { listTargets, previewSync, scanTargets } from '../adapters/index.js'
import type { createRepository } from '../central/index.js'
import { readNpmBundle } from '../central/npm-bundle.js'
import {
  rememberBinding,
  RequestError,
  requiredString,
  stringList,
  type Settings,
} from './helpers.js'

export async function updateSyncBindings({
  home,
  repositoryRoot,
  targetId,
  keys,
  resources,
  plan,
  settings,
}: {
  home: string
  repositoryRoot: string
  targetId: string
  keys?: string[]
  resources: Resource[]
  plan: SyncPlan
  settings: Settings
}) {
  if (!plan.changes.length) return
  const { candidates } = await scanTargets({
    home,
    repositoryRoot,
    targetIds: [targetId],
  })
  for (const change of plan.changes) {
    if (change.detail === 'runtime') continue
    if (change.action === 'delete') {
      settings.bindings = settings.bindings?.filter(
        (b) =>
          !(
            b.targetId === targetId &&
            b.kind === change.kind &&
            b.id === change.key.slice(change.kind.length + 1)
          ),
      )
      continue
    }
    const found = candidates.find((c) => keyOf(c.resource) === change.key)
    if (!found) continue
    const top = resources.find((r) => keyOf(r) === change.key)
    const owner = resources.find((r) =>
      r.components?.some((c) => keyOf(c) === change.key),
    )
    const key =
      keys?.find((k) => k === change.key || k.endsWith('/' + change.key)) ??
      (top ? change.key : owner && keyOf(owner) + '/' + change.key)
    if (key) rememberBinding(settings, found, key)
  }
}

function deliveryChoices(body: Record<string, unknown>) {
  return {
    cleanDuplicates: body.cleanDuplicates === true,
    cleanShared: body.cleanShared === true,
    preferComponents: stringList(body.preferComponents, '优先组件', true),
  }
}

export async function parseSyncArgs(
  home: string,
  repositoryRoot: string,
  body: Record<string, unknown>,
  emptyAllowed = false,
) {
  const targetId = requiredString(body.targetId, '目标 Agent')
  const kinds = stringList(body.kinds, '资源类型')
  const mode =
    body.mode === undefined
      ? body.keys === undefined
        ? 'reconcile'
        : 'selected'
      : body.mode
  if (mode !== 'reconcile' && mode !== 'selected')
    throw new RequestError('同步模式无效。')
  const keys =
    mode === 'selected' ? stringList(body.keys, '资源标识', true) : undefined
  const target = (await listTargets({ home, repositoryRoot })).find(
    ({ id }) => id === targetId,
  )
  if (!target) throw new RequestError(`未知 Agent ${targetId}。`)
  if (
    kinds.some(
      (kind) =>
        !(target.deliveryKinds ?? target.kinds).some(
          (supported) => supported === kind,
        ),
    )
  )
    throw new RequestError('目标不支持所选资源类型。')
  if (!emptyAllowed && !kinds.length)
    throw new RequestError('请选择至少一种资源类型。')
  if (mode === 'selected' && !keys?.length)
    throw new RequestError('请至少选择一项要分发的资源。')
  return {
    home,
    repositoryRoot,
    targetId,
    ...deliveryChoices(body),
    kinds: kinds as ResourceKind[],
    mode: mode as 'selected' | 'reconcile',
    keys,
  }
}

export async function buildBundlePlan({
  home,
  repositoryRoot,
  repository,
  baselines,
  body,
}: {
  baselines?: SyncBaselines
  home: string
  repositoryRoot: string
  repository: ReturnType<typeof createRepository>
  body: Record<string, unknown>
}) {
  const targetId = requiredString(body.targetId, '目标 Agent')
  const target = (await listTargets({ home, repositoryRoot })).find(
    ({ id }) => id === targetId,
  )
  if (!target) throw new RequestError(`未知 Agent ${targetId}。`)
  const bundle = await readNpmBundle(
    requiredString(body.from, 'npm 包目录'),
    repositoryRoot,
  )
  const warnings = [...bundle.warnings]
  const candidates = bundle.candidates.filter(({ resource }) => {
    if ((target.deliveryKinds ?? target.kinds).includes(resource.kind))
      return true
    warnings.push(`${target.name} 不支持 ${resource.name}（${resource.kind}）`)
    return false
  })
  const compared = (await repository.compare(candidates)).candidates
  const conflicts = compared.filter(({ status }) => status === 'conflict')
  if (conflicts.length && body.overwrite !== true) {
    throw new RequestError(
      `中央仓库已有同名且内容不同的资源：${conflicts.map(({ resource }) => resource.name).join('、')}。若选择包内版本，请启用覆盖后重新预览。`,
      409,
    )
  }
  for (const { resource } of conflicts)
    warnings.push(`将以 npm 包内的版本替换中央仓库资源：${resource.name}`)
  const selections = compared.map(({ id, status }) => ({
    id,
    replace: status === 'conflict',
  }))
  const resources = await repository.import(candidates, selections, {
    preview: true,
  })
  const options = resources.length
    ? {
        home,
        repositoryRoot,
        targetId,
        resources,
        ...deliveryChoices(body),
        baselines,
        kinds: [...new Set(resources.map(({ kind }) => kind))],
        keys: resources.map(keyOf),
      }
    : undefined
  const sync = options ? await previewSync(options) : undefined
  const result: BundlePlan = {
    packageName: bundle.name,
    packageVersion: bundle.version,
    resourceCount: resources.length,
    ...sync,
    notices: sync?.notices ?? [],
    changes: sync?.changes ?? [],
    warnings: [...new Set([...warnings, ...(sync?.warnings ?? [])])],
    affectedTargets: sync?.affectedTargets ?? [],
    revision: fingerprint([
      targetId,
      bundle.signature,
      compared,
      resources,
      warnings,
      sync,
    ]),
  }
  return { result, bundle, candidates, selections, options, sync }
}
