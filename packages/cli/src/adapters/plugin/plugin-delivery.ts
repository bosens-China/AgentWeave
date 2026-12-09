import type {
  PluginDelivery,
  Resource,
  SyncChange,
  SyncNotice,
} from '@agentweave/protocol'
import type { NativeTarget } from '../types.js'
import { keyOf } from '../files.js'
import type { Provider } from '../sync/components/sync-components.js'

export function describeDelivery(
  plugin: Resource,
  target: NativeTarget,
  {
    packaged,
    intactPackages,
    owners,
    provided,
    protectedPlugins,
    changes,
    notices,
    skipped,
    shared,
    warnings,
  }: {
    intactPackages: Set<string>
    owners: Map<string, string[]>
    packaged: Set<string>
    provided: Provider[]
    protectedPlugins: Set<string>
    changes: SyncChange[]
    notices: SyncNotice[]
    skipped: Record<string, string>
    shared: Record<string, string>
    warnings: string[]
  },
): PluginDelivery {
  const unsupportedReason = '目标缺少对应的组件适配'
  const key = keyOf(plugin)
  const method = protectedPlugins.has(plugin.id)
    ? 'protected'
    : packaged.has(plugin.id)
      ? 'package'
      : 'components'
  const items: PluginDelivery['items'] = (plugin.components ?? []).map(
    (resource) => {
      const component = keyOf(resource)
      const native = provided.some(
        (p) => p.plugin === plugin.name && keyOf(p.resource) === component,
      )
      if (
        method !== 'protected' &&
        (native ||
          (intactPackages.has(plugin.id) && resource.kind === 'instructions'))
      )
        return {
          key: component,
          result: 'package',
          ...(target.id === 'claude' &&
            resource.kind === 'skill' && {
              reason: '调用名 /' + plugin.id + ':' + resource.name,
            }),
        }
      const change = changes.find(
        (c) => c.key === component && c.action !== 'delete',
      )
      const notice = notices.find(
        (n) =>
          n.key === component &&
          'plugins' in n &&
          n.plugins.includes(plugin.name),
      )
      const problem = skipped[key + '/' + component] ?? skipped[component]
      const selected = owners.get(component)?.includes(plugin.name)
      if (
        change &&
        selected &&
        method !== 'protected' &&
        !skipped[key + '/' + component]
      )
        return {
          key: component,
          result: 'write',
          path: change.path,
          ...(problem && { reason: problem }),
        }
      if (
        method === 'protected' ||
        problem ||
        !['skill', 'mcp'].includes(resource.kind) ||
        !target.kinds.includes(resource.kind)
      )
        return {
          key: component,
          result: 'skip',
          reason:
            problem ??
            (method === 'protected' ? '保留现有安装' : unsupportedReason),
        }
      if (!selected && notice?.reason === 'pluginConflict')
        return {
          key: component,
          result: 'conflict',
          path: notice.path,
          reason: owners.get(component)?.length
            ? '已选择其他提供者的版本'
            : '保留现有版本',
        }
      if (change) return { key: component, result: 'write', path: change.path }
      return {
        key: component,
        result: 'reuse',
        path: shared[component] ?? notice?.path,
      }
    },
  )
  const intact = method === 'package' && intactPackages.has(plugin.id)
  const targetSupportsRules =
    target.plugin?.kind === 'cursor' ||
    target.plugin?.kind === 'antigravity' ||
    (target.plugin?.kind === 'custom' &&
      Boolean(target.plugin.spec.rulesFormat) &&
      target.plugin.spec.rulesFormat !== 'none')
  const targetSupportsAgents =
    target.plugin?.kind === 'codex' ||
    target.plugin?.kind === 'claude' ||
    target.plugin?.kind === 'cursor' ||
    target.plugin?.kind === 'antigravity' ||
    (target.plugin?.kind === 'custom' &&
      target.plugin.spec.supportsAgents !== false)
  for (const kind of plugin.unsupported ?? []) {
    const adapted =
      method === 'package' &&
      ((kind === 'rules' && targetSupportsRules) ||
        (kind === 'agents' && targetSupportsAgents))
    const deliveredAsPackage = intact || adapted
    items.push({
      key: kind,
      result: deliveredAsPackage ? 'package' : 'skip',
      ...(!deliveredAsPackage && { reason: unsupportedReason }),
    })
  }
  const blocked = items.some(
    (i) =>
      i.result === 'conflict' ||
      (i.result === 'skip' && (skipped[key + '/' + i.key] || skipped[i.key])) ||
      (i.result === 'write' && i.reason),
  )
  const planned = changes.filter(
    (c) =>
      c.key === key ||
      items.some((i) => i.result === 'write' && i.key === c.key),
  )
  const unavailable =
    method === 'components' && items.every((i) => i.result === 'skip')
  if (unavailable && !items.length)
    items.push({
      key,
      result: 'skip',
      reason:
        skipped[key] ??
        warnings.find((w) => w.includes(plugin.name)) ??
        '没有可交付的组件',
    })
  return {
    key,
    name: plugin.name,
    method,
    items,
    status:
      method === 'protected' || unavailable
        ? 'error'
        : blocked || planned.some((c) => c.action === 'overwrite')
          ? 'outdated'
          : planned.length
            ? 'missing'
            : items.some((i) => i.result === 'skip')
              ? 'partial'
              : 'synced',
  }
}
