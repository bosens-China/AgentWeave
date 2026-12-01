import type { Resource, ResourceKind, SyncMode } from '@agentweave/protocol'
import { keyOf } from './files.js'
import type { NativeTarget } from './types.js'

export function selectSyncResources({
  target,
  kinds,
  resources,
  mode,
  keys,
}: {
  target: NativeTarget
  kinds: ResourceKind[]
  resources: Resource[]
  mode: SyncMode
  keys?: string[]
}) {
  if (
    !Array.isArray(kinds) ||
    !kinds.length ||
    kinds.some((kind) => kind !== 'plugin' && !target.kinds.includes(kind))
  ) {
    throw new Error(`${target.name} 无法同步所选的资源类型`)
  }
  if (!Array.isArray(resources)) throw new Error('中央仓库资源列表无效')
  if (mode !== 'selected' && mode !== 'reconcile')
    throw new Error('同步模式无效')
  const selective = mode === 'selected'
  if (
    selective &&
    (!Array.isArray(keys) ||
      !keys.length ||
      keys.some((k) => typeof k !== 'string'))
  )
    throw new Error('请至少选择一项要分发的资源')
  const selectedKeys = new Set(selective ? keys : [])
  const candidates = new Map(
    resources.map((resource) => [keyOf(resource), resource]),
  )
  for (const resource of resources) {
    if (resource.kind !== 'plugin') continue
    for (const component of resource.components ?? [])
      candidates.set(`${keyOf(resource)}/${keyOf(component)}`, component)
  }
  if (selective && [...selectedKeys].some((key) => !candidates.has(key))) {
    throw new Error('所选资源已变化，请刷新后重试')
  }
  const requestedPlugins = kinds.includes('plugin')
    ? resources.filter(
        (r) =>
          r.kind === 'plugin' && (!selective || selectedKeys.has(keyOf(r))),
      )
    : []
  return { selective, selectedKeys, candidates, requestedPlugins }
}
