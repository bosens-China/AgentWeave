import type {
  Resource,
  ResourceKind,
  SyncNotice,
  SyncChange,
} from '@agentweave/protocol'
import { join } from 'node:path'
import { errorMessage } from '../../../errors.js'
import { fingerprint, keyOf } from '../../files.js'
import {
  retireComponents,
  type Entry,
  type openComponentLedger,
} from '../ledger/component-ledger.js'
import {
  relocateServer,
  runtimeLauncherVersion,
} from '../../plugin/plugin-runtime.js'
import { planComponents } from './sync-components.js'
import type { SectionPlan } from '../../types.js'

export function collectActiveRuntime(
  desired: Map<string, Resource>,
  section: SectionPlan,
  runtimeOf: Map<Resource, string>,
  activeRuntime: Set<string>,
) {
  for (const item of desired.values()) {
    if (section.skipped?.[keyOf(item)]) continue
    const root = runtimeOf.get(item)
    if (root) activeRuntime.add(root)
  }
}

export function planSyncComponents({
  local,
  shared,
  affected,
  kind,
  plugins,
  protectedPlugins,
  componentKeys,
  provided,
  home,
  runtimeTrees,
  runtimeOf,
  warnings,
  skipped,
  unconvertible,
  desired,
  notices,
  owners,
  choices,
  preferred,
  ledger,
  requestedPlugins,
  kinds,
  selective,
  cleanShared,
  retiring,
  restore,
  sharedCleanupPaths,
}: {
  local: Entry[]
  shared: Entry[]
  affected: Map<string, string[]>
  kind: ResourceKind
  plugins: Resource[]
  protectedPlugins: Set<string>
  componentKeys?: Set<string>
  provided: NonNullable<SectionPlan['provided']>
  home: string
  runtimeTrees: Map<string, Resource>
  runtimeOf: Map<Resource, string>
  warnings: string[]
  skipped: Record<string, string>
  unconvertible: Set<string>
  desired: Map<string, Resource>
  notices: SyncNotice[]
  owners: Map<string, string[]>
  choices: Set<string>
  preferred: Set<string>
  ledger: Awaited<ReturnType<typeof openComponentLedger>>
  requestedPlugins: Resource[]
  kinds: ResourceKind[]
  selective: boolean
  cleanShared: boolean
  retiring: Set<string>
  restore: Map<string, Record<string, unknown>>
  sharedCleanupPaths: string[]
}) {
  const hasExplicitPluginComponent = Boolean(
    componentKeys && [...componentKeys].some((k) => k.startsWith('plugin:')),
  )
  const unpackPlugins =
    kinds.includes('plugin') || hasExplicitPluginComponent
      ? plugins.filter((p) => !protectedPlugins.has(p.id))
      : []
  const available = unpackPlugins.map((plugin) => ({
    ...plugin,
    components: (plugin.components ?? []).flatMap((item) => {
      if (
        item.kind !== kind ||
        kind !== 'mcp' ||
        (componentKeys &&
          !componentKeys.has(keyOf(plugin) + '/' + keyOf(item))) ||
        provided.some(
          (p) => p.plugin === plugin.name && keyOf(p.resource) === keyOf(item),
        )
      )
        return [item]
      try {
        const root = join(
          home,
          '.agentweave',
          'runtime',
          fingerprint([
            plugin.files,
            plugin.modes ?? {},
            runtimeLauncherVersion,
          ]),
        )
        const portable = relocateServer(plugin, item, root)
        if (portable !== item) {
          runtimeTrees.set(root, plugin)
          runtimeOf.set(portable, root)
        }
        return [portable]
      } catch (error) {
        warnings.push(
          plugin.name + ' / ' + item.name + '：' + errorMessage(error),
        )
        skipped[keyOf(plugin) + '/' + keyOf(item)] = errorMessage(error)
        unconvertible.add(keyOf(item))
        return []
      }
    }),
  }))
  const { duplicates, allowUntracked } = planComponents({
    kind: kind as 'skill' | 'mcp',
    desired,
    plugins: available,
    provided,
    entries: [...local, ...shared],
    selectedKeys: componentKeys,
    notices,
    owners,
    choices,
    preferred,
  })
  retireComponents({
    kind,
    ledger,
    requestedPlugins,
    plugins,
    includePlugins: kinds.includes('plugin'),
    selective,
    local,
    affected,
    cleanShared,
    desired,
    owners,
    retiring,
    restore,
    warnings,
    sharedCleanupPaths,
  })
  if (kind === 'mcp') {
    const localIds = new Set(local.map((entry) => entry.resource.id))
    for (const [key, pluginNames] of owners) {
      if (!key.startsWith('mcp:')) continue
      const mcpId = key.slice('mcp:'.length)
      if (!localIds.has(mcpId) && desired.has(mcpId)) {
        warnings.push(
          `注意：插件 ${pluginNames.join('、')} 包含新增 MCP 服务「${mcpId}」，请确认安全后再应用`,
        )
      }
    }
  }
  return (entry: Entry) => {
    const key = keyOf(entry.resource)
    if (retiring.has(key)) return true
    if (unconvertible.has(key) || skipped[key]) return false
    const record = ledger.records.get(key)
    if (duplicates.has(entry)) return record?.origin !== 'replaced'
    return !record && allowUntracked(entry)
  }
}

export function installedProviders(
  provided: NonNullable<SectionPlan['provided']>,
  entries: {
    path?: string
    resource: Resource
    enabled?: boolean
    provided?: Resource[]
  }[],
  planned: SyncChange[],
) {
  const changed = new Set(planned.map((c) => c.key.toLowerCase()))
  for (const entry of entries) {
    if (
      entry.enabled === false ||
      changed.has(keyOf(entry.resource).toLowerCase())
    )
      continue
    for (const component of entry.provided ?? entry.resource.components ?? [])
      provided.push({
        plugin: entry.resource.name,
        resource: component,
        ...(entry.path &&
          component.kind === 'skill' && {
            path: join(entry.path, 'skills', component.id),
          }),
      })
  }
}
