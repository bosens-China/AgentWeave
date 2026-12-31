import { loadExternalAdapters } from '../adapters/external/external.js'
import { fingerprint } from '../adapters/files.js'
import { getMergeBase, readCommitStoreTree } from './git-client.js'
import {
  compareStoreTrees,
  diffRemovedResourceKeys,
  parseStoreTree,
} from './merge.js'
import {
  diffPolicyNewlyExcluded,
  type PolicyExclusionDelta,
} from './merge-policy.js'
import type { Notifier } from './notify.js'
import type { DistributeCallback } from './remote-init.js'
import {
  readLocalStoreTree,
  readRemoteRuntimeState,
  updateRemoteRuntimeState,
} from './remote-state.js'
import type { RemoteConfig, RemotePullResult } from './types.js'

export async function notifyOnce(params: {
  repositoryRoot: string
  notifyKey: string
  title: string
  message: string
  enabled: boolean
  notifier: Notifier
}): Promise<void> {
  if (!params.enabled) return
  const runtime = await readRemoteRuntimeState(params.repositoryRoot)
  if (runtime.lastNotifiedKey === params.notifyKey) return
  await params.notifier({ title: params.title, message: params.message })
  await updateRemoteRuntimeState(params.repositoryRoot, (cur) => ({
    ...cur,
    lastNotifiedKey: params.notifyKey,
  }))
}

export async function recordDistributionWarnings(params: {
  repositoryRoot: string
  config: RemoteConfig
  warnings: readonly string[]
  extraWarnings?: readonly string[]
  notifier?: Notifier
}): Promise<void> {
  const crossOsWarnings = [...new Set(params.warnings)].sort()
  const allWarnings = [
    ...new Set([...crossOsWarnings, ...(params.extraWarnings ?? [])]),
  ].sort()
  const warningNotifyKey = crossOsWarnings.length
    ? `cross-os:${fingerprint(crossOsWarnings)}`
    : undefined
  const current = await readRemoteRuntimeState(params.repositoryRoot)
  const shouldNotify = Boolean(
    warningNotifyKey &&
    params.config.notify &&
    params.notifier &&
    current.lastWarningNotifyKey !== warningNotifyKey,
  )
  if (shouldNotify && params.notifier) {
    await params.notifier({
      title: 'AgentWeave 跨系统兼容提醒',
      message: `${crossOsWarnings.length} 项 MCP 含异系统路径已跳过分发，请交由 AI 适配。`,
    })
  }
  await updateRemoteRuntimeState(params.repositoryRoot, (cur) => ({
    ...cur,
    lastWarnings: allWarnings.length ? allWarnings : undefined,
    lastWarningNotifyKey: !warningNotifyKey
      ? undefined
      : shouldNotify
        ? warningNotifyKey
        : cur.lastWarningNotifyKey,
  }))
}

export async function applyPolicyExclusions(params: {
  policyExclusions: PolicyExclusionDelta
  pruneResources: (resources: string[], targetIds?: string[]) => Promise<number>
  allowSharedSkillSplitPrune: boolean
}): Promise<{ prunedCount: number; warnings: string[] }> {
  let prunedCount = 0
  const warnings: string[] = []
  const byTarget = new Map<string, string[]>()
  for (const item of params.policyExclusions.targetExclusions) {
    const list = byTarget.get(item.targetId) ?? []
    list.push(item.key)
    byTarget.set(item.targetId, list)
  }
  for (const [targetId, keys] of byTarget) {
    prunedCount += await params.pruneResources(keys, [targetId])
  }
  if (params.policyExclusions.sharedSkillSplits.length) {
    if (params.allowSharedSkillSplitPrune) {
      prunedCount += await params.pruneResources(
        params.policyExclusions.sharedSkillSplits,
      )
    } else {
      warnings.push(
        `共享技能池拆分项（${params.policyExclusions.sharedSkillSplits.join('、')}）暂未清理：当前未自动分发，请先运行 agentweave sync --all --apply 为允许的平台写入私有副本后再运行 agentweave prune --all --apply。`,
      )
    }
  }
  return { prunedCount, warnings }
}

export async function applyCommitDelta(params: {
  repositoryRoot: string
  config: RemoteConfig
  prevCommit: string | undefined
  newCommit: string | undefined
  distributeAll: DistributeCallback
  pruneResources: (resources: string[], targetIds?: string[]) => Promise<number>
  listDetectedTargetContext?: () => Promise<{
    targetIds: string[]
    sharedConsumerIds: string[]
  }>
  notifier?: Notifier
  autoDistribute?: boolean
  syncDeletes?: boolean
  forceDistribute?: boolean
}) {
  let removedResources: string[] = []
  let prunedCount = 0
  let policyExclusions: PolicyExclusionDelta | undefined
  const changed = Boolean(
    params.newCommit && params.newCommit !== params.prevCommit,
  )
  const shouldSyncDeletes = params.syncDeletes ?? params.config.syncDeletes
  if (
    shouldSyncDeletes &&
    params.prevCommit &&
    params.newCommit &&
    params.prevCommit !== params.newCommit
  ) {
    const externalAdapters = await loadExternalAdapters(params.repositoryRoot)
    const [prevTree, nextTree] = await Promise.all([
      readCommitStoreTree(params.repositoryRoot, params.prevCommit),
      readCommitStoreTree(params.repositoryRoot, params.newCommit),
    ])
    removedResources = diffRemovedResourceKeys(
      prevTree,
      nextTree,
      externalAdapters,
    )
    if (removedResources.length > 0) {
      prunedCount += await params.pruneResources(removedResources)
    }
    if (params.listDetectedTargetContext) {
      const ctx = await params.listDetectedTargetContext()
      if (ctx.targetIds.length) {
        policyExclusions = diffPolicyNewlyExcluded({
          prev: parseStoreTree(prevTree, externalAdapters),
          next: parseStoreTree(nextTree, externalAdapters),
          targetIds: ctx.targetIds,
          sharedConsumerIds: ctx.sharedConsumerIds,
        })
      }
    }
  }
  let distributed: RemotePullResult['distributed']
  const shouldDistribute = params.autoDistribute ?? params.config.autoDistribute
  if (shouldDistribute && (changed || params.forceDistribute)) {
    distributed = await params.distributeAll()
  }
  const policyWarnings: string[] = []
  if (policyExclusions) {
    const res = await applyPolicyExclusions({
      policyExclusions,
      pruneResources: params.pruneResources,
      allowSharedSkillSplitPrune: Boolean(
        shouldDistribute && distributed && !distributed.skipped,
      ),
    })
    prunedCount += res.prunedCount
    policyWarnings.push(...res.warnings)
  }
  if (distributed) {
    await recordDistributionWarnings({
      repositoryRoot: params.repositoryRoot,
      config: params.config,
      warnings: distributed.warnings ?? [],
      extraWarnings: policyWarnings,
      notifier: params.notifier,
    })
  } else if (policyWarnings.length) {
    await updateRemoteRuntimeState(params.repositoryRoot, (cur) => ({
      ...cur,
      lastWarnings: [
        ...new Set([...(cur.lastWarnings ?? []), ...policyWarnings]),
      ].sort(),
    }))
  }
  const warnings = [
    ...new Set([...(distributed?.warnings ?? []), ...policyWarnings]),
  ]
  return {
    changed,
    removedResources,
    ...(prunedCount > 0 ? { prunedCount } : {}),
    distributed,
    ...(warnings.length ? { warnings } : {}),
  }
}

export async function recordConflictState(params: {
  repositoryRoot: string
  config: RemoteConfig
  remoteCommit: string
  notifier: Notifier
}) {
  const externalAdapters = await loadExternalAdapters(params.repositoryRoot)
  const localTree = await readLocalStoreTree(params.repositoryRoot)
  const remoteTree = await readCommitStoreTree(
    params.repositoryRoot,
    params.remoteCommit,
  )
  const mergeBase = await getMergeBase(
    params.repositoryRoot,
    'HEAD',
    params.remoteCommit,
  )
  const baseTree = mergeBase
    ? await readCommitStoreTree(params.repositoryRoot, mergeBase).catch(
        () => undefined,
      )
    : undefined
  const { conflicts } = compareStoreTrees(
    localTree,
    remoteTree,
    externalAdapters,
    baseTree,
  )
  const now = new Date().toISOString()
  const names = conflicts
    .map((c) => c.key)
    .slice(0, 3)
    .join('、')
  const message = conflicts.length
    ? `同步冲突（${conflicts.length} 项：${names}${conflicts.length > 3 ? ' 等' : ''}），请运行 agentweave remote resolve 处理。`
    : '同步发生 Git 合并冲突，请运行 agentweave remote resolve 处理。'
  await updateRemoteRuntimeState(params.repositoryRoot, (cur) => ({
    ...cur,
    state: 'conflict',
    lastCheckedAt: now,
    lastError: message,
    conflicts,
  }))
  await notifyOnce({
    repositoryRoot: params.repositoryRoot,
    notifyKey: `conflict:${params.remoteCommit}`,
    title: 'AgentWeave 同步冲突',
    message,
    enabled: params.config.notify,
    notifier: params.notifier,
  })
  return { conflicts, message }
}
