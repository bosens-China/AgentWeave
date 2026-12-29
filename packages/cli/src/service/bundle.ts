import type { Resource, ResourceKind, SyncPlan } from '@agentweave/protocol'
import { keyOf } from '../adapters/files.js'
import { listTargets, scanTargets } from '../adapters/index.js'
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
  if (!kinds.length) throw new RequestError('请选择至少一种资源类型。')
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
