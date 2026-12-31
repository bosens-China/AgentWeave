import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { loadExternalAdapters } from '../adapters/external/external.js'
import type { Tree } from '../adapters/types.js'
import { emptyTree } from '../central/workspace-layout.js'
import type { Settings } from '../service/helpers.js'
import { clampPollIntervalSec } from './autostart-templates.js'
import {
  commitStore,
  configureRemoteRepo,
  ensureManagedGitFiles,
  fetchBranch,
  getHeadCommit,
  lsRemoteHead,
  pointBranchToCommit,
  pushBranch,
  readCommitStoreTree,
  runGit,
} from './git-client.js'
import { buildMergedStoreTree, compareStoreTrees } from './merge.js'
import type { Notifier } from './notify.js'
import { recordDistributionWarnings } from './remote-delta.js'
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
} from './types.js'

export { runRemoteResolve } from './remote-resolve.js'

export type DistributeCallback = () => Promise<{
  appliedTargets: string[]
  changes: number
  skipped: boolean
  warnings?: string[]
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
  pruneResources?: (
    resources: string[],
    targetIds?: string[],
  ) => Promise<number>
  listDetectedTargetContext?: () => Promise<{
    targetIds: string[]
    sharedConsumerIds: string[]
  }>
  scanLocalExisting?: ScanLocalExistingCallback
  notifier?: Notifier
}

const CASE_INSENSITIVE_GIT_HOSTS = new Set([
  'github.com',
  'gitlab.com',
  'bitbucket.org',
])

export function canonicalRemoteUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const stripSuffix = (p: string) =>
    p
      .replace(/\/+$/u, '')
      .replace(/\.git$/iu, '')
      .replace(/\/+$/u, '')
  const schemeMatch =
    /^(?:https?|ssh|git):\/\/(?:[^/@]+@)?([^/]+)\/(.+)$/iu.exec(trimmed)
  if (schemeMatch) {
    const rawHost = schemeMatch[1].toLowerCase().replace(/:(?:22|80|443)$/u, '')
    const rawPath = stripSuffix(schemeMatch[2])
    const hostName = rawHost.split(':')[0]
    const normPath = CASE_INSENSITIVE_GIT_HOSTS.has(hostName)
      ? rawPath.toLowerCase()
      : rawPath
    return `${rawHost}/${normPath}`
  }
  const scpMatch = /^(?:[^/@:\s]+@)?([A-Za-z0-9.-]+):\/?([^\\/].*)$/u.exec(
    trimmed,
  )
  if (scpMatch && scpMatch[1].length > 1) {
    const rawHost = scpMatch[1].toLowerCase()
    const rawPath = stripSuffix(scpMatch[2])
    const normPath = CASE_INSENSITIVE_GIT_HOSTS.has(rawHost)
      ? rawPath.toLowerCase()
      : rawPath
    return `${rawHost}/${normPath}`
  }
  let local = trimmed
  if (/^file:\/\//iu.test(local)) {
    local = local.replace(/^file:\/\//iu, '')
    if (/^\/[A-Za-z]:[\\/]/u.test(local)) local = local.slice(1)
  }
  local = local.replace(/\\/gu, '/')
  if (/^[A-Za-z]:\//u.test(local)) {
    local = local[0].toLowerCase() + local.slice(1)
  }
  return stripSuffix(local)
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
    await runGit(
      ['fetch', '--no-tags', '--depth=1', url, `refs/heads/${branch}`],
      {
        cwd: tempDir,
        timeoutMs: 45_000,
      },
    )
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

  const existingSettings = await deps.readSettings()
  if (existingSettings.remote?.enabled) {
    const boundUrl = existingSettings.remote.url.trim()
    const sameRepo = canonicalRemoteUrl(boundUrl) === canonicalRemoteUrl(url)
    if (!options.apply && sameRepo) {
      return {
        mode: 'already-linked',
        url: boundUrl,
        branch: existingSettings.remote.branch,
        remoteEmpty: false,
        localEmpty: false,
        remoteOnly: [],
        localOnly: [],
        same: [],
        conflicts: [],
        secretWarnings: [],
        requiresResolution: false,
        applied: false,
      }
    }
    const hint = sameRepo
      ? `当前已绑定该远程仓库（${boundUrl}）；如需重新初始化请先运行 agentweave remote disconnect --yes，修改参数请用 agentweave remote config。`
      : `当前已绑定远程仓库（${boundUrl}），一次仅支持绑定一个仓库；如需更换请先运行 agentweave remote disconnect --yes 解除绑定。`
    throw new Error(hint)
  }

  const externalAdapters = await loadExternalAdapters(deps.repositoryRoot)
  const remoteHead = await lsRemoteHead(
    tmpdir(),
    url,
    options.branch?.trim() || undefined,
  )
  const branch = remoteHead.branch
  const localTree = await readLocalStoreTree(deps.repositoryRoot)
  const remoteEmpty = remoteHead.empty

  if (!options.apply) {
    const remoteTree = remoteEmpty
      ? emptyTree()
      : await fetchRemoteStoreReadOnly(url, branch)
    const comparison = compareStoreTrees(
      localTree,
      remoteTree,
      externalAdapters,
    )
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
        ? {
            localExistingCount: localExisting.count,
            localExistingKeys: localExisting.keys,
          }
        : {}),
      ...comparison,
      secretWarnings:
        mode === 'fresh-pull' ? [] : scanTreeForSecrets(localTree),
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
      : scanTreeForSecrets(
          mode === 'join-merge' && mergedTree ? mergedTree : localTree,
        )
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
    pollIntervalSec: clampPollIntervalSec(
      options.pollIntervalSec ?? settings.remote?.pollIntervalSec ?? 60,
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
        throw new Error(
          `推送到远程仓库失败：${pushRes.stderr || '请检查仓库权限与网络'}`,
        )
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
        throw new Error(
          `合并后推送到远程仓库失败：${pushRes.stderr || '请稍后重试'}`,
        )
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
  if (
    config.autoDistribute &&
    (mode === 'fresh-pull' || mode === 'join-merge')
  ) {
    distributed = await deps.distributeAll()
    await recordDistributionWarnings({
      repositoryRoot: deps.repositoryRoot,
      config,
      warnings: distributed.warnings ?? [],
      notifier: deps.notifier,
    })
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
