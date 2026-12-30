import type { Resource } from '@agentweave/protocol'
import type { Tree } from '../adapters/types.js'
import { object } from '../adapters/files.js'
import type { ExternalDiscoverAdapter } from '../central/plugin/plugin-discover.js'
import { resourceKey, sameContent } from '../central/resource.js'
import {
  normalizeSyncPolicy,
  SYNC_POLICY_FILE,
} from '../central/sync-policy.js'
import {
  decode,
  indexFile,
  layout,
  readWorkspace,
  type Catalog,
  type State,
} from '../central/workspace-layout.js'
import { applyMergedPolicy, compareSyncPolicy } from './merge-policy.js'
import type {
  ConflictChoice,
  RemoteCompareItem,
  RemoteConflictItem,
} from './types.js'

export type ParsedStoreSnapshot = {
  state: State<Record<string, unknown>>
  primary?: string
  policyRaw?: string
  policy?: ReturnType<typeof normalizeSyncPolicy>
}

function canonicalResourceKey(resource: Pick<Resource, 'kind' | 'id'>): string {
  return resourceKey(resource).normalize('NFC').toLowerCase()
}

export function parseStoreTree(
  tree: Tree,
  externalAdapters: ExternalDiscoverAdapter[] = [],
): ParsedStoreSnapshot {
  const rawIndex = tree.files[indexFile]
  const index: Catalog<Record<string, unknown>> = rawIndex
    ? (JSON.parse(decode(rawIndex)) as Catalog<Record<string, unknown>>)
    : { version: 2, entries: [], sources: [] }
  if (index.version !== 2) {
    throw new Error(
      `不支持的中央仓库索引版本：${String((index as { version?: unknown }).version)}，请升级 @agentweave/cli。`,
    )
  }
  const state = readWorkspace(tree, index, externalAdapters)
  let policyRaw: string | undefined
  let policy: ReturnType<typeof normalizeSyncPolicy> | undefined
  if (Object.hasOwn(tree.files, SYNC_POLICY_FILE)) {
    policyRaw = decode(tree.files[SYNC_POLICY_FILE])
    try {
      policy = normalizeSyncPolicy(JSON.parse(policyRaw.replace(/^\uFEFF/u, '')))
    } catch {
      // Keep raw policy text for comparison even if malformed.
    }
  }
  return { state, primary: index.primary, policyRaw, policy }
}

function summarizeResource(resource: Resource): string {
  if (resource.kind === 'instructions') {
    const lines = (resource.text ?? '').split(/\r?\n/u).length
    return `${lines} 行规则`
  }
  if (resource.kind === 'mcp') {
    const cfg = resource.config as Record<string, unknown> | undefined
    return typeof cfg?.url === 'string'
      ? cfg.url
      : typeof cfg?.command === 'string'
        ? cfg.command
        : 'MCP 配置'
  }
  const fileCount = Object.keys(resource.files ?? {}).length
  return resource.kind === 'plugin'
    ? `${resource.format ?? 'plugin'} · ${fileCount} 个文件`
    : `${fileCount} 个文件`
}

export function compareStoreTrees(
  localTree: Tree,
  remoteTree: Tree,
  externalAdapters: ExternalDiscoverAdapter[] = [],
  baseTree?: Tree,
): {
  remoteOnly: RemoteCompareItem[]
  localOnly: RemoteCompareItem[]
  same: RemoteCompareItem[]
  conflicts: RemoteConflictItem[]
} {
  const local = parseStoreTree(localTree, externalAdapters)
  const remote = parseStoreTree(remoteTree, externalAdapters)
  const base = baseTree ? parseStoreTree(baseTree, externalAdapters) : undefined

  const localMap = new Map(local.state.resources.map((r) => [canonicalResourceKey(r), r]))
  const remoteMap = new Map(remote.state.resources.map((r) => [canonicalResourceKey(r), r]))
  const baseMap = new Map(
    (base?.state.resources ?? []).map((r) => [canonicalResourceKey(r), r]),
  )

  const remoteOnly: RemoteCompareItem[] = []
  const localOnly: RemoteCompareItem[] = []
  const same: RemoteCompareItem[] = []
  const conflicts: RemoteConflictItem[] = []

  const allKeys = [
    ...new Set([...localMap.keys(), ...remoteMap.keys(), ...baseMap.keys()]),
  ].sort()

  for (const normKey of allKeys) {
    const localRes = localMap.get(normKey)
    const remoteRes = remoteMap.get(normKey)
    const baseRes = baseMap.get(normKey)
    if (!localRes && !remoteRes) continue

    const displayKey = resourceKey((localRes ?? remoteRes)!)
    if (localRes && !remoteRes) {
      if (baseRes) {
        if (!sameContent(localRes, baseRes)) {
          conflicts.push({
            key: displayKey,
            kind: localRes.kind,
            id: localRes.id,
            name: localRes.name,
            localSummary: `已修改（${summarizeResource(localRes)}）`,
            remoteSummary: '远端已删除',
          })
        }
        continue
      }
      localOnly.push({
        key: displayKey,
        kind: localRes.kind,
        id: localRes.id,
        name: localRes.name,
      })
      continue
    }

    if (!localRes && remoteRes) {
      if (baseRes) {
        if (!sameContent(remoteRes, baseRes)) {
          conflicts.push({
            key: displayKey,
            kind: remoteRes.kind,
            id: remoteRes.id,
            name: remoteRes.name,
            localSummary: '本机已删除',
            remoteSummary: `已修改（${summarizeResource(remoteRes)}）`,
          })
        }
        continue
      }
      remoteOnly.push({
        key: displayKey,
        kind: remoteRes.kind,
        id: remoteRes.id,
        name: remoteRes.name,
      })
      continue
    }

    if (localRes && remoteRes) {
      if (sameContent(localRes, remoteRes)) {
        same.push({
          key: displayKey,
          kind: remoteRes.kind,
          id: remoteRes.id,
          name: remoteRes.name,
        })
      } else if (baseRes && sameContent(localRes, baseRes)) {
        remoteOnly.push({
          key: displayKey,
          kind: remoteRes.kind,
          id: remoteRes.id,
          name: remoteRes.name,
        })
      } else if (baseRes && sameContent(remoteRes, baseRes)) {
        localOnly.push({
          key: displayKey,
          kind: localRes.kind,
          id: localRes.id,
          name: localRes.name,
        })
      } else {
        conflicts.push({
          key: displayKey,
          kind: localRes.kind,
          id: localRes.id,
          name: localRes.name || remoteRes.name,
          localSummary: summarizeResource(localRes),
          remoteSummary: summarizeResource(remoteRes),
        })
      }
    }
  }

  compareSyncPolicy(local, remote, base, {
    remoteOnly,
    localOnly,
    same,
    conflicts,
  })

  return { remoteOnly, localOnly, same, conflicts }
}

export function buildMergedStoreTree(
  localTree: Tree,
  remoteTree: Tree,
  resolutions: Record<string, ConflictChoice>,
  defaultChoice?: ConflictChoice,
  externalAdapters: ExternalDiscoverAdapter[] = [],
  baseTree?: Tree,
): { tree: Tree; appliedResolutions: Record<string, ConflictChoice> } {
  const local = parseStoreTree(localTree, externalAdapters)
  const remote = parseStoreTree(remoteTree, externalAdapters)
  const base = baseTree ? parseStoreTree(baseTree, externalAdapters) : undefined
  const comparison = compareStoreTrees(
    localTree,
    remoteTree,
    externalAdapters,
    baseTree,
  )

  const appliedResolutions: Record<string, ConflictChoice> = {}
  const unresolved: string[] = []
  for (const conflict of comparison.conflicts) {
    const chosen =
      resolutions[conflict.key] ??
      resolutions[conflict.key.toLowerCase()] ??
      defaultChoice
    if (!chosen) unresolved.push(conflict.key)
    else appliedResolutions[conflict.key] = chosen
  }
  if (unresolved.length) {
    throw new Error(
      `存在未解决的冲突项：${unresolved.join('、')}。请使用 --resolve KIND:ID=local|remote 或 --conflict local|remote 指定保留版本。`,
    )
  }

  const localMap = new Map(local.state.resources.map((r) => [canonicalResourceKey(r), r]))
  const remoteMap = new Map(remote.state.resources.map((r) => [canonicalResourceKey(r), r]))
  const baseMap = new Map(
    (base?.state.resources ?? []).map((r) => [canonicalResourceKey(r), r]),
  )
  const mergedResources: Resource[] = []

  const allKeys = [
    ...new Set([...localMap.keys(), ...remoteMap.keys(), ...baseMap.keys()]),
  ].sort()
  for (const normKey of allKeys) {
    const localRes = localMap.get(normKey)
    const remoteRes = remoteMap.get(normKey)
    const baseRes = baseMap.get(normKey)
    if (!localRes && !remoteRes) continue

    const displayKey = resourceKey((localRes ?? remoteRes)!)
    if (localRes && !remoteRes) {
      if (baseRes) {
        const choice = appliedResolutions[displayKey]
        if (choice === 'local') mergedResources.push(localRes)
      } else {
        mergedResources.push(localRes)
      }
    } else if (!localRes && remoteRes) {
      if (baseRes) {
        const choice = appliedResolutions[displayKey]
        if (choice === 'remote') mergedResources.push(remoteRes)
      } else {
        mergedResources.push(remoteRes)
      }
    } else if (localRes && remoteRes) {
      let chosen: Resource
      let other: Resource
      if (baseRes && sameContent(localRes, baseRes) && !sameContent(remoteRes, baseRes)) {
        chosen = remoteRes
        other = localRes
      } else if (
        baseRes &&
        sameContent(remoteRes, baseRes) &&
        !sameContent(localRes, baseRes)
      ) {
        chosen = localRes
        other = remoteRes
      } else {
        const choice = appliedResolutions[displayKey] ?? 'remote'
        chosen = choice === 'local' ? localRes : remoteRes
        other = choice === 'local' ? remoteRes : localRes
      }
      const tags = [...new Set([...(chosen.tags ?? []), ...(other.tags ?? [])])].sort()
      mergedResources.push(tags.length ? { ...chosen, tags } : chosen)
    }
  }

  const sourceMap = new Map<string, Record<string, unknown>>()
  for (const source of remote.state.sources) {
    if (object(source) && typeof source.id === 'string') sourceMap.set(source.id, source)
  }
  for (const source of local.state.sources) {
    if (object(source) && typeof source.id === 'string' && !sourceMap.has(source.id)) {
      sourceMap.set(source.id, source)
    }
  }

  const mergedTree = layout(
    { resources: mergedResources, sources: [...sourceMap.values()] },
    remote.primary ?? local.primary,
  )
  applyMergedPolicy(mergedTree.files, local, remote, base, appliedResolutions)
  return { tree: mergedTree, appliedResolutions }
}

export function diffRemovedResourceKeys(
  prevTree: Tree,
  nextTree: Tree,
  externalAdapters: ExternalDiscoverAdapter[] = [],
): string[] {
  const prev = parseStoreTree(prevTree, externalAdapters)
  const next = parseStoreTree(nextTree, externalAdapters)
  const nextKeys = new Set(next.state.resources.map((r) => canonicalResourceKey(r)))
  return prev.state.resources
    .filter((r) => !nextKeys.has(canonicalResourceKey(r)))
    .map((r) => resourceKey(r))
    .sort()
}
