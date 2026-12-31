import { loadExternalAdapters } from '../adapters/external/external.js'
import {
  commitStore,
  ensureManagedGitFiles,
  fetchBranch,
  getHeadCommit,
  getMergeBase,
  pointBranchToCommit,
  pushBranch,
  readCommitStoreTree,
} from './git-client.js'
import {
  buildMergedStoreTree,
  compareStoreTrees,
  diffRemovedResourceKeys,
  parseStoreTree,
} from './merge.js'
import {
  diffPolicyNewlyExcluded,
  type PolicyExclusionDelta,
} from './merge-policy.js'
import {
  applyPolicyExclusions,
  recordDistributionWarnings,
} from './remote-delta.js'
import type { RemoteInitDeps, RemoteResolveOptions } from './remote-init.js'
import {
  readLocalStoreTree,
  replaceStoreTree,
  updateRemoteRuntimeState,
} from './remote-state.js'
import { scanTreeForSecrets } from './secrets.js'
import type { RemoteResolveResult } from './types.js'

export async function runRemoteResolve(
  deps: RemoteInitDeps,
  options: RemoteResolveOptions,
): Promise<RemoteResolveResult> {
  const settings = await deps.readSettings()
  const config = settings.remote
  if (!config?.enabled) {
    throw new Error(
      '当前未配置远程 Git 同步，请先运行 agentweave remote init <URL>。',
    )
  }
  const externalAdapters = await loadExternalAdapters(deps.repositoryRoot)
  const fetched = await fetchBranch(deps.repositoryRoot, config.branch)
  if (!fetched) throw new Error(`未能获取远端分支 ${config.branch}。`)

  const localTree = await readLocalStoreTree(deps.repositoryRoot)
  const remoteTree = await readCommitStoreTree(deps.repositoryRoot, fetched)
  const mergeBase = await getMergeBase(deps.repositoryRoot, 'HEAD', fetched)
  const baseTree = mergeBase
    ? await readCommitStoreTree(deps.repositoryRoot, mergeBase).catch(
        () => undefined,
      )
    : undefined
  const comparison = compareStoreTrees(
    localTree,
    remoteTree,
    externalAdapters,
    baseTree,
  )

  if (!options.apply) {
    return {
      applied: false,
      conflicts: comparison.conflicts,
      message: comparison.conflicts.length
        ? `发现 ${comparison.conflicts.length} 项冲突，请传 --resolve KIND:ID=local|remote 或 --conflict local|remote 并加 --apply 执行。`
        : '当前无内容冲突，可直接传 --apply 完成合并同步。',
    }
  }

  const { tree: mergedTree, appliedResolutions } = buildMergedStoreTree(
    localTree,
    remoteTree,
    options.resolutions ?? {},
    options.conflict,
    externalAdapters,
    baseTree,
  )

  const allowSecrets = options.allowSecrets ?? config.allowSecrets ?? false
  if (!allowSecrets) {
    const findings = scanTreeForSecrets(mergedTree)
    if (findings.length) {
      throw new Error(
        `合并结果包含 ${findings.length} 处疑似明文密钥，已中止推送（传 --allow-secrets 可放行）。`,
      )
    }
  }

  await pointBranchToCommit(deps.repositoryRoot, config.branch, fetched)
  await replaceStoreTree(deps.repositoryRoot, mergedTree)
  await ensureManagedGitFiles(deps.repositoryRoot)
  const { committed, commit } = await commitStore(
    deps.repositoryRoot,
    `merge(store): resolve conflicts from ${config.deviceId}`,
  )
  const finalCommit = commit ?? (await getHeadCommit(deps.repositoryRoot))
  let pushed = false
  if (committed) {
    const pushRes = await pushBranch(deps.repositoryRoot, config.branch)
    if (!pushRes.ok) {
      throw new Error(`冲突合并后推送失败：${pushRes.stderr || '请稍后重试'}`)
    }
    pushed = true
  }

  const now = new Date().toISOString()
  await updateRemoteRuntimeState(deps.repositoryRoot, (cur) => ({
    ...cur,
    state: 'idle',
    lastSyncedCommit: finalCommit,
    lastCheckedAt: now,
    lastSyncedAt: now,
    ...(pushed ? { lastPushAt: now } : {}),
    conflicts: undefined,
    lastError: undefined,
    lastNotifiedKey: undefined,
  }))
  let policyExclusions: PolicyExclusionDelta | undefined
  if (config.syncDeletes && deps.pruneResources) {
    const removed = diffRemovedResourceKeys(
      localTree,
      mergedTree,
      externalAdapters,
    )
    if (removed.length > 0) await deps.pruneResources(removed)
    if (deps.listDetectedTargetContext) {
      const ctx = await deps.listDetectedTargetContext()
      if (ctx.targetIds.length) {
        policyExclusions = diffPolicyNewlyExcluded({
          prev: parseStoreTree(localTree, externalAdapters),
          next: parseStoreTree(mergedTree, externalAdapters),
          targetIds: ctx.targetIds,
          sharedConsumerIds: ctx.sharedConsumerIds,
        })
      }
    }
  }
  const shouldDistribute = options.autoDistribute ?? config.autoDistribute
  const distributed = shouldDistribute ? await deps.distributeAll() : undefined
  const policyWarnings: string[] = []
  if (policyExclusions && deps.pruneResources) {
    const res = await applyPolicyExclusions({
      policyExclusions,
      pruneResources: deps.pruneResources,
      allowSharedSkillSplitPrune: Boolean(
        shouldDistribute && distributed && !distributed.skipped,
      ),
    })
    policyWarnings.push(...res.warnings)
  }
  if (distributed) {
    await recordDistributionWarnings({
      repositoryRoot: deps.repositoryRoot,
      config,
      warnings: distributed.warnings ?? [],
      extraWarnings: policyWarnings,
      notifier: deps.notifier,
    })
  } else if (policyWarnings.length) {
    await updateRemoteRuntimeState(deps.repositoryRoot, (cur) => ({
      ...cur,
      lastWarnings: [
        ...new Set([...(cur.lastWarnings ?? []), ...policyWarnings]),
      ].sort(),
    }))
  }
  return {
    applied: true,
    conflicts: comparison.conflicts,
    resolved: appliedResolutions,
    commit: finalCommit,
    pushed,
    distributed,
    ...(policyWarnings.length ? { warnings: policyWarnings } : {}),
    message: '冲突已解决并完成同步。',
  }
}
