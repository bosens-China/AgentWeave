import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { loadExternalAdapters } from '../adapters/external/external.js'
import type { Tree } from '../adapters/types.js'
import { emptyTree } from '../central/workspace-layout.js'
import type { Settings } from '../service/helpers.js'
import {
  commitStore,
  configureRemoteRepo,
  ensureManagedGitFiles,
  fetchBranch,
  getHeadCommit,
  getMergeBase,
  lsRemoteHead,
  pointBranchToCommit,
  pushBranch,
  readCommitStoreTree,
  runGit,
} from './git-client.js'
import {
  buildMergedStoreTree,
  compareStoreTrees,
  diffRemovedResourceKeys,
} from './merge.js'
import {
  createDeviceId,
  readLocalStoreTree,
  replaceStoreTree,
  updateRemoteRuntimeState,
} from './remote-state.js'
import { scanTreeForSecrets } from './secrets.js'
import type {
  ConflictChoice,
  RemoteConfig,
  RemoteInitResult,
  RemoteJoinPlan,
  RemoteResolveResult,
} from './types.js'

export type DistributeCallback = () => Promise<{
  appliedTargets: string[]
  changes: number
  skipped: boolean
}>

export type ScanLocalExistingCallback = () => Promise<{
  count: number
  keys: string[]
}>

export type RemoteInitDeps = {
  home: string
  repositoryRoot: string
  readSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<void>
  distributeAll: DistributeCallback
  pruneResources?: (resources: string[]) => Promise<number>
  scanLocalExisting?: ScanLocalExistingCallback
}

export type RemoteInitOptions = {
  url: string
  branch?: string
  apply?: boolean
  conflict?: ConflictChoice
  resolutions?: Record<string, ConflictChoice>
  autoPush?: boolean
  autoDistribute?: boolean
  syncDeletes?: boolean
  pollIntervalSec?: number
  notify?: boolean
  allowSecrets?: boolean
  autostart?: boolean
}

export type RemoteResolveOptions = {
  apply?: boolean
  conflict?: ConflictChoice
  resolutions?: Record<string, ConflictChoice>
  autoDistribute?: boolean
  allowSecrets?: boolean
}

async function fetchRemoteStoreReadOnly(
  url: string,
  branch: string,
): Promise<Tree> {
  const tempDir = await mkdtemp(`${tmpdir()}/agentweave-remote-preview-`)
  try {
    await runGit(['init', '--bare'], { cwd: tempDir })
    await runGit(['fetch', '--no-tags', '--depth=1', url, `refs/heads/${branch}`], {
      cwd: tempDir,
      timeoutMs: 45_000,
    })
    return await readCommitStoreTree(tempDir, 'FETCH_HEAD')
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

export async function runRemoteInit(
  deps: RemoteInitDeps,
  options: RemoteInitOptions,
): Promise<RemoteInitResult> {
  const url = options.url.trim()
  if (!url) throw new Error('请提供远程 Git 仓库地址。')

  const externalAdapters = await loadExternalAdapters(deps.repositoryRoot)
  const remoteHead = await lsRemoteHead(tmpdir(), url, options.branch?.trim() || undefined)
  const branch = remoteHead.branch
  const localTree = await readLocalStoreTree(deps.repositoryRoot)
  const remoteEmpty = remoteHead.empty

  if (!options.apply) {
    const remoteTree = remoteEmpty
      ? emptyTree()
      : await fetchRemoteStoreReadOnly(url, branch)
    const comparison = compareStoreTrees(localTree, remoteTree, externalAdapters)
    const localEmpty =
      !comparison.localOnly.length &&
      !comparison.same.length &&
      !comparison.conflicts.length
    const mode: RemoteJoinPlan['mode'] = remoteEmpty
      ? 'bootstrap-push'
      : localEmpty
        ? 'fresh-pull'
        : 'join-merge'
    const localExisting =
      mode === 'fresh-pull' && deps.scanLocalExisting
        ? await deps.scanLocalExisting().catch(() => undefined)
        : undefined
    return {
      mode,
      url,
      branch,
      remoteEmpty,
      localEmpty,
      ...(localExisting?.count
        ? { localExistingCount: localExisting.count, localExistingKeys: localExisting.keys }
        : {}),
      ...comparison,
      secretWarnings: mode === 'fresh-pull' ? [] : scanTreeForSecrets(localTree),
      requiresResolution: comparison.conflicts.length > 0,
      applied: false,
    }
  }

  // Apply path: fetch remote into repositoryRoot ONCE (eliminating TOCTOU between preview and apply).
  let remoteTree: Tree = emptyTree()
  let fetchedCommit: string | undefined
  if (!remoteEmpty) {
    await configureRemoteRepo(deps.repositoryRoot, url, branch)
    fetchedCommit = await fetchBranch(deps.repositoryRoot, branch)
    if (!fetchedCommit) throw new Error(`未能拉取远端分支 ${branch}。`)
    remoteTree = await readCommitStoreTree(deps.repositoryRoot, fetchedCommit)
  }

  const comparison = compareStoreTrees(localTree, remoteTree, externalAdapters)
  const localEmpty =
    comparison.localOnly.length === 0 &&
    comparison.same.length === 0 &&
    comparison.conflicts.length === 0
  const mode: RemoteJoinPlan['mode'] = remoteEmpty
    ? 'bootstrap-push'
    : localEmpty
      ? 'fresh-pull'
      : 'join-merge'

  const resolutions = options.resolutions ?? {}
  let mergedTree: Tree | undefined
  if (mode === 'join-merge') {
    const merged = buildMergedStoreTree(
      localTree,
      remoteTree,
      resolutions,
      options.conflict,
      externalAdapters,
    )
    mergedTree = merged.tree
  }

  const secretsToCheck =
    mode === 'fresh-pull'
      ? []
      : scanTreeForSecrets(mode === 'join-merge' && mergedTree ? mergedTree : localTree)
  if (!options.allowSecrets && secretsToCheck.length > 0) {
    const preview = secretsToCheck
      .slice(0, 5)
      .map((s) => `${s.path} (${s.location}): ${s.reason} [${s.preview}]`)
      .join('\n')
    throw new Error(
      `推送前检测到 ${secretsToCheck.length} 处疑似明文密钥，已中止推送：\n${preview}\n请改为 \${ENV_VAR} 占位符，或在确认安全后传入 --allow-secrets。`,
    )
  }

  const settings = await deps.readSettings()
  const config: RemoteConfig = {
    enabled: true,
    url,
    branch,
    autoPush: options.autoPush ?? settings.remote?.autoPush ?? true,
    autoDistribute:
      options.autoDistribute ?? settings.remote?.autoDistribute ?? true,
    syncDeletes: options.syncDeletes ?? settings.remote?.syncDeletes ?? true,
    pollIntervalSec: Math.max(
      15,
      Math.floor(options.pollIntervalSec ?? settings.remote?.pollIntervalSec ?? 60),
    ),
    notify: options.notify ?? settings.remote?.notify ?? true,
    ...(options.allowSecrets ? { allowSecrets: true } : {}),
    deviceId: settings.remote?.deviceId ?? createDeviceId(),
  }

  if (remoteEmpty) {
    await configureRemoteRepo(deps.repositoryRoot, url, branch)
  }

  let finalCommit: string | undefined
  let pushed = false

  if (mode === 'bootstrap-push') {
    const { commit } = await commitStore(
      deps.repositoryRoot,
      `chore(store): bootstrap from ${config.deviceId}`,
    )
    if (commit) {
      const pushRes = await pushBranch(deps.repositoryRoot, branch)
      if (!pushRes.ok) {
        throw new Error(`推送到远程仓库失败：${pushRes.stderr || '请检查仓库权限与网络'}`)
      }
      finalCommit = commit
      pushed = true
    }
  } else if (mode === 'fresh-pull') {
    await replaceStoreTree(deps.repositoryRoot, remoteTree)
    await pointBranchToCommit(deps.repositoryRoot, branch, fetchedCommit!)
    await ensureManagedGitFiles(deps.repositoryRoot)
    finalCommit = fetchedCommit
  } else {
    await pointBranchToCommit(deps.repositoryRoot, branch, fetchedCommit!)
    await replaceStoreTree(deps.repositoryRoot, mergedTree!)
    await ensureManagedGitFiles(deps.repositoryRoot)
    const { committed, commit } = await commitStore(
      deps.repositoryRoot,
      `merge(store): join from ${config.deviceId}`,
    )
    finalCommit = commit ?? (await getHeadCommit(deps.repositoryRoot))
    if (committed) {
      const pushRes = await pushBranch(deps.repositoryRoot, branch)
      if (!pushRes.ok) {
        throw new Error(`合并后推送到远程仓库失败：${pushRes.stderr || '请稍后重试'}`)
      }
      pushed = true
    }
  }

  await deps.saveSettings({
    ...settings,
    initialized: true,
    remote: config,
  })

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

  let distributed: RemoteInitResult['distributed']
  if (config.autoDistribute && (mode === 'fresh-pull' || mode === 'join-merge')) {
    distributed = await deps.distributeAll()
  }

  return {
    mode,
    url,
    branch,
    remoteEmpty,
    localEmpty,
    ...comparison,
    secretWarnings: secretsToCheck,
    requiresResolution: comparison.conflicts.length > 0,
    applied: true,
    commit: finalCommit,
    pushed,
    distributed,
  }
}

export async function runRemoteResolve(
  deps: RemoteInitDeps,
  options: RemoteResolveOptions,
): Promise<RemoteResolveResult> {
  const settings = await deps.readSettings()
  const config = settings.remote
  if (!config?.enabled) {
    throw new Error('当前未配置远程 Git 同步，请先运行 agentweave remote init <URL>。')
  }
  const externalAdapters = await loadExternalAdapters(deps.repositoryRoot)
  const fetched = await fetchBranch(deps.repositoryRoot, config.branch)
  if (!fetched) throw new Error(`未能获取远端分支 ${config.branch}。`)

  const localTree = await readLocalStoreTree(deps.repositoryRoot)
  const remoteTree = await readCommitStoreTree(deps.repositoryRoot, fetched)
  const mergeBase = await getMergeBase(deps.repositoryRoot, 'HEAD', fetched)
  const baseTree = mergeBase
    ? await readCommitStoreTree(deps.repositoryRoot, mergeBase).catch(() => undefined)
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
  if (config.syncDeletes && deps.pruneResources) {
    const removed = diffRemovedResourceKeys(localTree, mergedTree, externalAdapters)
    if (removed.length > 0) await deps.pruneResources(removed)
  }
  const shouldDistribute = options.autoDistribute ?? config.autoDistribute
  const distributed = shouldDistribute ? await deps.distributeAll() : undefined
  return {
    applied: true,
    conflicts: comparison.conflicts,
    resolved: appliedResolutions,
    commit: finalCommit,
    pushed,
    distributed,
    message: '冲突已解决并完成同步。',
  }
}
