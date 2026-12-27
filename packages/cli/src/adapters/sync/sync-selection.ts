import type {
  Resource,
  ResourceKind,
  SyncMode,
  SyncPolicy,
} from '@agentweave/protocol'
import {
  EMPTY_SYNC_POLICY,
  evaluateTargetPolicy,
  isResourceAllowedForTarget,
  readSyncPolicy,
} from '../../central/sync-policy.js'
import { join } from 'node:path'
import { actualPath, keyOf, object, validResourceId } from '../files.js'
import { matchesBuiltinMcp } from '../builtin/codex-builtin-mcp.js'
import { isSharedPoolConsumer } from '../shared-paths.js'
import { UNIVERSAL_SKILLS_REL } from '../targets.js'
import type { NativeTarget } from '../types.js'

const VALID_RESOURCE_KINDS = new Set<ResourceKind>([
  'skill',
  'mcp',
  'instructions',
  'plugin',
])

function parseTopLevelResourceKey(
  key: string,
): { kind: ResourceKind; id: string } | null {
  if (key.includes('/')) return null
  const idx = key.indexOf(':')
  if (idx <= 0 || idx === key.length - 1) return null
  const kind = key.slice(0, idx) as ResourceKind
  if (!VALID_RESOURCE_KINDS.has(kind)) return null
  return { kind, id: key.slice(idx + 1) }
}

export async function resolveSyncPolicySelection({
  home,
  repositoryRoot,
  explicitPolicy,
  targets,
  target,
  allCentralResources,
  kinds,
  mode,
  keys,
  warnings,
  skipped,
}: {
  home: string
  repositoryRoot?: string
  explicitPolicy?: SyncPolicy
  targets: NativeTarget[]
  target: NativeTarget
  allCentralResources: Resource[]
  kinds: ResourceKind[]
  mode: SyncMode
  keys?: string[]
  warnings: string[]
  skipped: Record<string, string>
}) {
  const syncPolicy =
    explicitPolicy ??
    (repositoryRoot ? await readSyncPolicy(repositoryRoot) : EMPTY_SYNC_POLICY)
  const sharedRoot = await actualPath(join(home, UNIVERSAL_SKILLS_REL))
  const sharedConsumerIds: string[] = []
  for (const t of targets) {
    if (t.detected && (await isSharedPoolConsumer(t, sharedRoot))) {
      sharedConsumerIds.push(t.id)
    }
  }
  const evaluated = evaluateTargetPolicy({
    policy: syncPolicy,
    targetId: target.id,
    resources: allCentralResources,
    sharedConsumerIds,
    unpackPluginMcps: !target.plugin,
  })
  const selected = applySyncPolicyToSelection({
    allCentralResources,
    syncPolicy,
    target,
    kinds,
    mode,
    keys,
    warnings,
    skipped,
  })
  return { ...evaluated, ...selected }
}

export function applySyncPolicyToSelection({
  allCentralResources,
  syncPolicy,
  target,
  kinds,
  mode,
  keys,
  warnings,
  skipped,
}: {
  allCentralResources: Resource[]
  syncPolicy: SyncPolicy
  target: NativeTarget
  kinds: ResourceKind[]
  mode: SyncMode
  keys?: string[]
  warnings: string[]
  skipped: Record<string, string>
}) {
  const resources = allCentralResources.filter((r) =>
    isResourceAllowedForTarget(syncPolicy, target.id, r),
  )
  let effectiveKeys = keys
  if (mode === 'selected' && keys?.length) {
    const excludedSet = new Set(
      allCentralResources
        .filter((r) => !isResourceAllowedForTarget(syncPolicy, target.id, r))
        .map((r) => keyOf(r)),
    )
    effectiveKeys = keys.filter((key) => {
      const parentKey = key.includes('/') ? key.slice(0, key.indexOf('/')) : ''
      if (
        !excludedSet.has(key) &&
        (!parentKey || !excludedSet.has(parentKey))
      ) {
        return true
      }
      const reason = `${key} 受分发策略限制，跳过分发到 ${target.name}`
      warnings.push(reason)
      skipped[key] = reason
      return false
    })
  }
  const selection =
    mode === 'selected' && (!effectiveKeys || !effectiveKeys.length)
      ? {
          selective: true,
          selectedKeys: new Set<string>(),
          deletedKeys: new Set<string>(),
          candidates: new Map<string, Resource>(),
          requestedPlugins: [] as Resource[],
        }
      : selectSyncResources({
          target,
          kinds,
          resources,
          mode,
          keys: effectiveKeys,
        })
  return { resources, keys: effectiveKeys, ...selection }
}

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
  const deletedKeys = new Set<string>()
  if (selective) {
    for (const key of selectedKeys) {
      if (candidates.has(key)) continue
      const parsed = parseTopLevelResourceKey(key)
      if (!parsed) throw new Error('所选资源已变化，请刷新后重试')
      deletedKeys.add(key)
    }
  }
  const requestedPlugins = kinds.includes('plugin')
    ? resources.filter(
        (r) =>
          r.kind === 'plugin' && (!selective || selectedKeys.has(keyOf(r))),
      )
    : []
  return { selective, selectedKeys, deletedKeys, candidates, requestedPlugins }
}

export function prepareSelectedResources({
  requestedPlugins,
  supportsNativePlugin,
  target,
  warnings,
  selectedKeys,
  selective,
  resources,
  keys,
  kinds,
  candidates,
}: {
  requestedPlugins: Resource[]
  supportsNativePlugin: boolean
  target: NativeTarget
  warnings: string[]
  selectedKeys: Set<string>
  selective: boolean
  resources: Resource[]
  keys?: string[]
  kinds: ResourceKind[]
  candidates: Map<string, Resource>
}): Resource[] {
  for (const plugin of requestedPlugins) {
    if (!supportsNativePlugin) {
      warnings.push(plugin.name + ' → ' + target.name + '：拆分为独立组件')
      for (const name of plugin.unsupported ?? [])
        warnings.push(plugin.name + '：跳过 ' + name)
      if (!plugin.components?.length)
        warnings.push(plugin.name + ' 没有可独立分发的组件')
    }
    for (const c of plugin.components ?? []) {
      if (c.kind === 'skill' || c.kind === 'mcp') {
        selectedKeys.add(keyOf(plugin) + '/' + keyOf(c))
        if (!target.kinds.includes(c.kind))
          warnings.push(plugin.name + '：目标无法加载 ' + keyOf(c))
      } else if (!supportsNativePlugin)
        warnings.push(plugin.name + '：跳过 ' + keyOf(c))
    }
  }
  const selectedResources = selective
    ? resources.filter((r) => selectedKeys.has(keyOf(r)))
    : resources
  if (
    selective &&
    (keys ?? []).some((key) => {
      const kind =
        candidates.get(key)?.kind ?? parseTopLevelResourceKey(key)?.kind
      return !kind || !kinds.includes(kind)
    })
  ) {
    throw new Error('所选资源与本次同步类型不一致')
  }
  if (selective) {
    for (const key of selectedKeys) {
      const component = candidates.get(key)
      if (component && key.includes('/') && component.kind === 'instructions')
        selectedResources.push(component)
    }
  }
  return selectedResources
}

export function collectSyncKinds({
  kinds,
  requestedPlugins,
  target,
  ledgerKeys,
}: {
  kinds: ResourceKind[]
  requestedPlugins: Resource[]
  target: NativeTarget
  ledgerKeys: Iterable<string>
}) {
  const syncKinds = [...new Set(kinds)].sort()
  const extraKinds = new Set<Resource['kind']>()
  const recordedKeys = [...ledgerKeys]
  if (kinds.includes('plugin')) {
    for (const kind of ['skill', 'mcp'] as const) {
      const needed =
        requestedPlugins.some((p) =>
          p.components?.some((c) => c.kind === kind),
        ) || recordedKeys.some((k) => k.startsWith(kind + ':'))
      if (target.kinds.includes(kind) && needed && !syncKinds.includes(kind)) {
        syncKinds.push(kind)
        extraKinds.add(kind)
      }
    }
  }
  return { syncKinds, extraKinds }
}

export function computeCentralIds(
  resources: Resource[],
  plugins: Resource[],
  target: NativeTarget,
  supportsNativePlugin: boolean,
) {
  const centralPluginIds = new Set(plugins.map((p) => p.id.toLowerCase()))
  const centralSkillIds = new Set(
    resources.filter((r) => r.kind === 'skill').map((r) => r.id.toLowerCase()),
  )
  const centralMcpIds = new Set(
    resources.filter((r) => r.kind === 'mcp').map((r) => r.id),
  )
  for (const plugin of plugins) {
    for (const comp of plugin.components ?? []) {
      if (!supportsNativePlugin && comp.kind === 'skill') {
        centralSkillIds.add(comp.id.toLowerCase())
      }
      if (!target.plugin && comp.kind === 'mcp') {
        centralMcpIds.add(comp.id)
      }
    }
  }
  return { centralPluginIds, centralSkillIds, centralMcpIds }
}

export function buildDesiredMap({
  selectedResources,
  kind,
  extraKinds,
  targetId,
  protectedKeys,
  warnings,
  skipped,
}: {
  selectedResources: Resource[]
  kind: ResourceKind
  extraKinds: Set<ResourceKind>
  targetId: string
  protectedKeys: Set<string>
  warnings: string[]
  skipped: Record<string, string>
}) {
  const desired = new Map<string, Resource>()
  for (const resource of selectedResources) {
    if (extraKinds.has(kind) || !object(resource) || resource.kind !== kind)
      continue
    if (targetId === 'codex' && protectedKeys.has(keyOf(resource))) {
      const reason = '目标中的同名内置 MCP 由平台维护，本次保留'
      warnings.push(resource.name + '：' + reason)
      skipped[keyOf(resource)] = reason
      continue
    }
    if (!validResourceId(resource.id)) {
      const reason = `「${resource.name}」的资源标识无效，跳过分发：${resource.id}`
      warnings.push(reason)
      skipped[keyOf(resource)] = reason
      continue
    }
    if (desired.has(resource.id))
      throw new Error(`中央仓库中存在重复资源：${keyOf(resource)}`)
    desired.set(resource.id, resource)
  }
  return desired
}

export function filterProtectedResources(
  resources: Resource[],
  builtins: Resource[],
  targetId: string,
) {
  const protectedKeys = new Set(
    Array.isArray(resources)
      ? resources
          .filter((resource) => matchesBuiltinMcp(resource, builtins))
          .map(keyOf)
      : [],
  )
  if (targetId === 'codex')
    for (const builtin of builtins) protectedKeys.add(keyOf(builtin))
  const filtered = Array.isArray(resources)
    ? resources.filter((resource) => !matchesBuiltinMcp(resource, builtins))
    : resources
  return { resources: filtered, protectedKeys }
}
