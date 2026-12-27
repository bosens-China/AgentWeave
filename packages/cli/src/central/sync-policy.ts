import type {
  ResourceKind,
  SyncPolicy,
  SyncPolicyResourceRule,
  SyncPolicyTargetRule,
  SyncPolicyUpdateRequest,
} from '@agentweave/protocol'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const VALID_KINDS = new Set<ResourceKind>([
  'skill',
  'mcp',
  'instructions',
  'plugin',
])
const TARGET_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/u

export const SYNC_POLICY_FILE = 'sync-policy.json'

export const EMPTY_SYNC_POLICY: SyncPolicy = {
  version: 1,
  targets: {},
  resources: {},
}

export function syncPolicyPath(repositoryRoot: string): string {
  return join(repositoryRoot, 'store', SYNC_POLICY_FILE)
}

function normalizeTargetId(raw: string): string {
  const id = raw.trim().toLowerCase()
  if (!TARGET_ID_RE.test(id)) {
    throw new Error(`无效的目标平台标识：${raw}`)
  }
  return id
}

function parseResourceKey(raw: string): {
  kind: ResourceKind
  id: string
  canonical: string
} {
  const trimmed = raw.trim()
  const idx = trimmed.indexOf(':')
  if (idx <= 0 || idx === trimmed.length - 1 || trimmed.includes('/')) {
    throw new Error(
      `无效的资源键：${raw}（应为 KIND:ID，例如 plugin:ponytail、mcp:fetch、skill:orca-cli）`,
    )
  }
  const kind = trimmed.slice(0, idx) as ResourceKind
  if (!VALID_KINDS.has(kind)) {
    throw new Error(
      `未知的资源类型：${kind}（可选：skill、mcp、instructions、plugin）`,
    )
  }
  const id = trimmed.slice(idx + 1).trim()
  if (!id) throw new Error(`无效的资源键：${raw}`)
  const canonicalId = kind === 'mcp' ? id : id.toLowerCase()
  return { kind, id: canonicalId, canonical: `${kind}:${canonicalId}` }
}

function normalizeExcludeEntry(raw: string): string {
  const trimmed = raw.trim()
  if (VALID_KINDS.has(trimmed as ResourceKind)) return trimmed
  return parseResourceKey(trimmed).canonical
}

function canonicalKeyForResource(resource: {
  kind: ResourceKind
  id: string
}): string {
  const id = resource.kind === 'mcp' ? resource.id : resource.id.toLowerCase()
  return `${resource.kind}:${id}`
}

export function normalizeSyncPolicy(raw: unknown): SyncPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('store/sync-policy.json 格式无效，必须为 JSON 对象')
  }
  const record = raw as Record<string, unknown>
  if (record.version !== 1) {
    const label =
      typeof record.version === 'number'
        ? `v${record.version}`
        : String(record.version ?? '缺失')
    const hint =
      typeof record.version === 'number' && record.version > 1
        ? '，请升级 AgentWeave 后重试'
        : ''
    throw new Error(`store/sync-policy.json 版本（${label}）不受支持${hint}`)
  }
  const targets: Record<string, SyncPolicyTargetRule> = {}
  if (record.targets !== undefined) {
    if (
      !record.targets ||
      typeof record.targets !== 'object' ||
      Array.isArray(record.targets)
    ) {
      throw new Error('store/sync-policy.json 中的 targets 必须为对象')
    }
    for (const [rawTarget, rule] of Object.entries(
      record.targets as Record<string, unknown>,
    ).sort(([a], [b]) => a.localeCompare(b))) {
      const targetId = normalizeTargetId(rawTarget)
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
        throw new Error(`目标 ${rawTarget} 的策略规则必须为对象`)
      }
      const excludeRaw = (rule as Record<string, unknown>).exclude
      if (excludeRaw !== undefined && !Array.isArray(excludeRaw)) {
        throw new Error(`目标 ${rawTarget} 的 exclude 必须为字符串数组`)
      }
      const exclude = [
        ...new Set([
          ...(targets[targetId]?.exclude ?? []),
          ...(excludeRaw ?? []).map((item) => {
            if (typeof item !== 'string') {
              throw new Error(`目标 ${rawTarget} 的 exclude 仅支持字符串`)
            }
            return normalizeExcludeEntry(item)
          }),
        ]),
      ].sort()
      if (exclude.length) targets[targetId] = { exclude }
    }
  }

  const resources: Record<string, SyncPolicyResourceRule> = {}
  if (record.resources !== undefined) {
    if (
      !record.resources ||
      typeof record.resources !== 'object' ||
      Array.isArray(record.resources)
    ) {
      throw new Error('store/sync-policy.json 中的 resources 必须为对象')
    }
    for (const [rawKey, rule] of Object.entries(
      record.resources as Record<string, unknown>,
    ).sort(([a], [b]) => a.localeCompare(b))) {
      const key = parseResourceKey(rawKey).canonical
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
        throw new Error(`资源 ${rawKey} 的策略规则必须为对象`)
      }
      const onlyRaw = (rule as Record<string, unknown>).only
      if (onlyRaw !== undefined && !Array.isArray(onlyRaw)) {
        throw new Error(`资源 ${rawKey} 的 only 必须为字符串数组`)
      }
      if (onlyRaw !== undefined) {
        const only = [
          ...new Set([
            ...(resources[key]?.only ?? []),
            ...onlyRaw.map((item) => {
              if (typeof item !== 'string') {
                throw new Error(`资源 ${rawKey} 的 only 仅支持平台标识字符串`)
              }
              return normalizeTargetId(item)
            }),
          ]),
        ].sort()
        if (only.length) resources[key] = { only }
      }
    }
  }

  return { version: 1, targets, resources }
}

export async function readSyncPolicy(
  repositoryRoot: string,
): Promise<SyncPolicy> {
  const file = syncPolicyPath(repositoryRoot)
  let raw: string
  try {
    raw = (await readFile(file, 'utf8')).replace(/^\uFEFF/u, '')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { version: 1, targets: {}, resources: {} }
    }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`无法解析 ${file}，请检查 JSON 语法`, { cause: error })
  }
  return normalizeSyncPolicy(parsed)
}

export async function writeSyncPolicy(
  repositoryRoot: string,
  policy: SyncPolicy,
): Promise<SyncPolicy> {
  const normalized = normalizeSyncPolicy(policy)
  const file = syncPolicyPath(repositoryRoot)
  if (
    !Object.keys(normalized.targets).length &&
    !Object.keys(normalized.resources).length
  ) {
    await rm(file, { force: true }).catch(() => {})
    return normalized
  }
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, `${JSON.stringify(normalized, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })
  return normalized
}

export function applySyncPolicyUpdate(
  current: SyncPolicy,
  update: SyncPolicyUpdateRequest,
): SyncPolicy {
  const targets: Record<string, SyncPolicyTargetRule> = structuredClone(
    current.targets,
  )
  const resources: Record<string, SyncPolicyResourceRule> = structuredClone(
    current.resources,
  )

  if (update.action === 'exclude-add' || update.action === 'exclude-remove') {
    const targetId = normalizeTargetId(update.targetId)
    if (!update.entries.length) {
      throw new Error('请至少指定一个资源类型或资源键（如 plugin:ponytail）')
    }
    const entries = update.entries.map(normalizeExcludeEntry)
    const set = new Set(targets[targetId]?.exclude ?? [])
    for (const entry of entries) {
      if (update.action === 'exclude-add') set.add(entry)
      else set.delete(entry)
    }
    if (set.size) targets[targetId] = { exclude: [...set].sort() }
    else delete targets[targetId]
  } else if (update.action === 'exclude-clear') {
    delete targets[normalizeTargetId(update.targetId)]
  } else if (update.action === 'only-set') {
    const key = parseResourceKey(update.resourceKey).canonical
    if (!update.targets.length) {
      throw new Error('请至少指定一个允许分发的目标平台')
    }
    resources[key] = {
      only: [...new Set(update.targets.map(normalizeTargetId))].sort(),
    }
  } else if (update.action === 'only-clear') {
    delete resources[parseResourceKey(update.resourceKey).canonical]
  }

  return normalizeSyncPolicy({ version: 1, targets, resources })
}

export function isResourceAllowedForTarget(
  policy: SyncPolicy,
  targetId: string,
  resource: { kind: ResourceKind; id: string },
): boolean {
  const normalizedTarget = targetId.toLowerCase()
  const canonicalKey = canonicalKeyForResource(resource)
  const exclude = policy.targets[normalizedTarget]?.exclude
  if (exclude?.includes(resource.kind) || exclude?.includes(canonicalKey)) {
    return false
  }
  const only = policy.resources[canonicalKey]?.only
  if (only?.length) {
    return only.includes(normalizedTarget)
  }
  return true
}

export function isSharedSkillSplit(
  policy: SyncPolicy,
  sharedConsumerIds: readonly string[],
  skillId: string,
): boolean {
  if (!sharedConsumerIds.length) return false
  return sharedConsumerIds.some(
    (targetId) =>
      !isResourceAllowedForTarget(policy, targetId, {
        kind: 'skill',
        id: skillId,
      }),
  )
}

export function evaluateTargetPolicy({
  policy,
  targetId,
  resources,
  sharedConsumerIds,
  unpackPluginMcps = false,
}: {
  policy: SyncPolicy
  targetId: string
  resources: readonly {
    kind: ResourceKind
    id: string
    components?: readonly { kind: ResourceKind; id: string }[]
  }[]
  sharedConsumerIds: readonly string[]
  unpackPluginMcps?: boolean
}) {
  const excludedPluginIds = new Set<string>()
  const excludedMcpIds = new Set<string>()
  const excludedSkillIds = new Set<string>()
  const splitSkillIds = new Set<string>()

  for (const r of resources) {
    const allowed = isResourceAllowedForTarget(policy, targetId, r)
    if (!allowed) {
      if (r.kind === 'plugin') {
        excludedPluginIds.add(r.id.toLowerCase())
        if (unpackPluginMcps) {
          for (const c of r.components ?? []) {
            if (c.kind === 'mcp') excludedMcpIds.add(c.id)
          }
        }
      } else if (r.kind === 'mcp') excludedMcpIds.add(r.id)
      else if (r.kind === 'skill') excludedSkillIds.add(r.id.toLowerCase())
    }
    if (
      r.kind === 'skill' &&
      isSharedSkillSplit(policy, sharedConsumerIds, r.id)
    ) {
      splitSkillIds.add(r.id.toLowerCase())
    }
  }

  const instructionResources = resources.filter(
    (r) => r.kind === 'instructions',
  )
  const instructionsAllowed = instructionResources.length
    ? instructionResources.some((r) =>
        isResourceAllowedForTarget(policy, targetId, r),
      )
    : isResourceAllowedForTarget(policy, targetId, {
        kind: 'instructions',
        id: 'agents',
      })

  return {
    excludedPluginIds,
    excludedMcpIds,
    excludedSkillIds,
    splitSkillIds,
    instructionsAllowed,
  }
}
