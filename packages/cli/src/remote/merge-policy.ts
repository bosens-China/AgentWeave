import { isDeepStrictEqual } from 'node:util'
import { resourceKey } from '../central/resource.js'
import {
  EMPTY_SYNC_POLICY,
  isResourceAllowedForTarget,
  isSharedSkillSplit,
  SYNC_POLICY_FILE,
} from '../central/sync-policy.js'
import { encode } from '../central/workspace-layout.js'
import type { ParsedStoreSnapshot } from './merge.js'
import type {
  ConflictChoice,
  RemoteCompareItem,
  RemoteConflictItem,
} from './types.js'

export const POLICY_KEY = 'policy:sync-policy'

function summarizePolicy(snapshot: ParsedStoreSnapshot): string {
  if (!snapshot.policy) return 'sync-policy.json'
  const targets = Object.keys(snapshot.policy.targets).length
  const resources = Object.keys(snapshot.policy.resources).length
  return `${targets} 个平台规则 · ${resources} 个资源规则`
}

export function policyEqual(
  a: ParsedStoreSnapshot,
  b: ParsedStoreSnapshot,
): boolean {
  if (a.policyRaw === undefined && b.policyRaw === undefined) return true
  if (a.policyRaw === undefined || b.policyRaw === undefined) return false
  return a.policy && b.policy
    ? isDeepStrictEqual(a.policy, b.policy)
    : a.policyRaw === b.policyRaw
}

export function compareSyncPolicy(
  local: ParsedStoreSnapshot,
  remote: ParsedStoreSnapshot,
  base: ParsedStoreSnapshot | undefined,
  out: {
    remoteOnly: RemoteCompareItem[]
    localOnly: RemoteCompareItem[]
    same: RemoteCompareItem[]
    conflicts: RemoteConflictItem[]
  },
) {
  const hasLocal = local.policyRaw !== undefined
  const hasRemote = remote.policyRaw !== undefined
  const hasBase = base?.policyRaw !== undefined
  const item: RemoteCompareItem = {
    key: POLICY_KEY,
    kind: 'policy',
    id: 'sync-policy',
    name: 'sync-policy.json',
  }

  if (hasLocal && !hasRemote) {
    if (!hasBase) out.localOnly.push(item)
    else if (base && !policyEqual(local, base)) {
      out.conflicts.push({
        ...item,
        localSummary: `已修改（${summarizePolicy(local)}）`,
        remoteSummary: '远端已删除',
      })
    }
    return
  }
  if (!hasLocal && hasRemote) {
    if (!hasBase) out.remoteOnly.push(item)
    else if (base && !policyEqual(remote, base)) {
      out.conflicts.push({
        ...item,
        localSummary: '本机已删除',
        remoteSummary: `已修改（${summarizePolicy(remote)}）`,
      })
    }
    return
  }
  if (hasLocal && hasRemote) {
    if (policyEqual(local, remote)) out.same.push(item)
    else if (base && policyEqual(local, base)) out.remoteOnly.push(item)
    else if (base && policyEqual(remote, base)) out.localOnly.push(item)
    else {
      out.conflicts.push({
        ...item,
        localSummary: summarizePolicy(local),
        remoteSummary: summarizePolicy(remote),
      })
    }
  }
}

export function applyMergedPolicy(
  files: Record<string, string>,
  local: ParsedStoreSnapshot,
  remote: ParsedStoreSnapshot,
  base: ParsedStoreSnapshot | undefined,
  appliedResolutions: Record<string, ConflictChoice>,
) {
  const hasLocal = local.policyRaw !== undefined
  const hasRemote = remote.policyRaw !== undefined
  const hasBase = base?.policyRaw !== undefined
  if (hasLocal && !hasRemote) {
    if (!hasBase || appliedResolutions[POLICY_KEY] === 'local') {
      files[SYNC_POLICY_FILE] = encode(local.policyRaw!)
    }
  } else if (!hasLocal && hasRemote) {
    if (!hasBase || appliedResolutions[POLICY_KEY] === 'remote') {
      files[SYNC_POLICY_FILE] = encode(remote.policyRaw!)
    }
  } else if (hasLocal && hasRemote) {
    const choice =
      appliedResolutions[POLICY_KEY] ??
      (base && policyEqual(remote, base) && !policyEqual(local, base)
        ? 'local'
        : 'remote')
    files[SYNC_POLICY_FILE] = encode(
      choice === 'local' ? local.policyRaw! : remote.policyRaw!,
    )
  }
}

export type PolicyExclusionDelta = {
  targetExclusions: Array<{ targetId: string; key: string }>
  sharedSkillSplits: string[]
}

export function diffPolicyNewlyExcluded(params: {
  prev: ParsedStoreSnapshot
  next: ParsedStoreSnapshot
  targetIds: readonly string[]
  sharedConsumerIds: readonly string[]
}): PolicyExclusionDelta {
  if (policyEqual(params.prev, params.next)) {
    return { targetExclusions: [], sharedSkillSplits: [] }
  }
  const prevPolicy = params.prev.policy ?? EMPTY_SYNC_POLICY
  const nextPolicy = params.next.policy ?? EMPTY_SYNC_POLICY
  const targetExclusions: Array<{ targetId: string; key: string }> = []
  const sharedSkillSplits: string[] = []

  for (const resource of params.next.state.resources) {
    const key = resourceKey(resource)
    for (const targetId of params.targetIds) {
      const wasAllowed = isResourceAllowedForTarget(
        prevPolicy,
        targetId,
        resource,
      )
      const nowAllowed = isResourceAllowedForTarget(
        nextPolicy,
        targetId,
        resource,
      )
      if (wasAllowed && !nowAllowed) {
        targetExclusions.push({ targetId, key })
      }
    }
    if (resource.kind === 'skill') {
      const wasSplit = isSharedSkillSplit(
        prevPolicy,
        params.sharedConsumerIds,
        resource.id,
      )
      const nowSplit = isSharedSkillSplit(
        nextPolicy,
        params.sharedConsumerIds,
        resource.id,
      )
      if (!wasSplit && nowSplit) {
        sharedSkillSplits.push(key)
      }
    }
  }

  return {
    targetExclusions,
    sharedSkillSplits: [...new Set(sharedSkillSplits)].sort(),
  }
}
