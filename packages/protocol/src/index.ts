export type ResourceKind = 'skill' | 'mcp' | 'instructions' | 'plugin'
export type McpTransport = 'stdio' | 'streamable-http' | 'sse'
export type NewResource = { id: string; tags?: string[] } & (
  | { kind: 'skill'; description: string; text: string }
  | { kind: 'instructions'; text: string }
  | {
      kind: 'mcp'
      transport: 'stdio'
      command: string
      args?: string[]
      env?: Record<string, string>
    }
  | {
      kind: 'mcp'
      transport: 'streamable-http' | 'sse'
      url: string
      headers?: Record<string, string>
    }
)
export type PluginFormat =
  | 'codex'
  | 'portable'
  | 'claude'
  | 'cursor'
  | 'antigravity'
  | 'pi'
  | 'copilot'
export type Resource = {
  kind: ResourceKind
  id: string
  name: string
  tags?: string[]
  files?: Record<string, string>
  modes?: Record<string, number>
  config?: Record<string, unknown>
  text?: string
  sourceFormat?: PluginFormat
  format?: PluginFormat
  components?: Resource[]
  unsupported?: string[]
  sourcePath?: string
}

export type Target = {
  id: string
  name: string
  detected: boolean
  kinds: ResourceKind[]
  deliveryKinds?: ResourceKind[]
  mcpTransports?: McpTransport[]
  instructionsPaths?: string[]
}
export type Candidate = {
  readers?: string[]
  physicalPath?: string
  id: string
  targetId: string
  resource: Resource
  updatedAt?: string
  builtin?: boolean
  bundledBy?: string[]
  componentConflict?: string[]
  componentAlternatives?: string[]
}
export type ComparedCandidate = Candidate & {
  status: 'new' | 'same' | 'conflict'
  localChange?: 'added' | 'updated'
  contentHash: string
  description?: string
  author?: string
  version?: string
  conflictWithRepository?: boolean
  mcpComparison?: {
    fields: Record<string, string>
    repositoryDifferences?: string[]
  }
}
export type Selection = { id: string; replace?: boolean }
export type ScanIssue = {
  builtin?: boolean
  id: string
  targetId: string
  kind: ResourceKind
  name?: string
  description?: string
  warning: string
  reason: string
  editable: boolean
}
export type MissingLocal = {
  targetId: string
  kind: ResourceKind
  name: string
  key: string
}
export type LocalRemoval = Omit<MissingLocal, 'key'> & {
  resourceId: string
  key?: string
}
export type Scan = {
  missing?: MissingLocal[]
  localChanges: { removed: LocalRemoval[] }
  targets: Pick<Target, 'id' | 'name'>[]
  candidates: ComparedCandidate[]
  warnings: string[]
  issues: ScanIssue[]
}

export type Scope = {
  kinds: ResourceKind[]
  targetId?: string
  keys?: string[]
}
export type Profile = { targetId: string; kinds: ResourceKind[] }
export type SyncMode = 'reconcile' | 'selected'
export type SyncRequest = Profile & {
  mode?: SyncMode
  keys?: string[]
  cleanDuplicates?: boolean
  cleanShared?: boolean
  preferComponents?: string[]
  removePiOverride?: boolean
}
export type LocalRisk =
  | 'local-only'
  | 'local-modified'
  | 'both-modified'
  | 'unverified'
export type SyncNotice = {
  kind: ResourceKind
  key: string
  name: string
  path?: string
  retained?: 'local-differs' | 'shared' | 'plugin-conflict'
  contentHash?: string
  affectedTargets?: string[]
  localRisk?: LocalRisk
} & (
  | {
      reason: 'protected'
      management: 'builtin' | 'account' | 'unverified-bundle'
    }
  | { reason: 'providedByPlugin' | 'pluginConflict'; plugins: string[] }
)
export type SyncChange = {
  action: 'add' | 'overwrite' | 'delete'
  kind: ResourceKind
  key: string
  name: string
  path: string
  physicalPath?: string
  detail?: 'unregister' | 'runtime'
  localRisk?: LocalRisk
  affectedTargets?: string[]
  contentHash?: string
}
export type PluginDelivery = {
  key: string
  name: string
  method: 'package' | 'components' | 'protected'
  status: ResourceTargetStatus
  items: {
    key: string
    result: 'package' | 'write' | 'reuse' | 'conflict' | 'skip'
    path?: string
    reason?: string
  }[]
}
export type SyncPlan = {
  deliveries?: PluginDelivery[]
  notices?: SyncNotice[]
  changes: SyncChange[]
  warnings: string[]
  affectedTargets: string[]
  sharedSkills?: Record<string, string>
  tracking?: boolean
  sharedCleanupPaths?: string[]
  choices?: string[]
  piOverridePath?: string
  revision: string
}
export type Capabilities = {
  version: string
  apiVersions: number[]
  features: string[]
}
export type UpdateCheckResult = {
  currentVersion: string
  latestVersion?: string
  hasUpdate: boolean
  releaseUrl: string
  error?: string
}
export type BundleRequest = Pick<
  SyncRequest,
  'preferComponents' | 'cleanShared' | 'cleanDuplicates'
> & {
  from: string
  targetId: string
  overwrite?: boolean
}
export type BundlePlan = SyncPlan & {
  packageName: string
  packageVersion: string
  resourceCount: number
}
export type Drift = Omit<SyncPlan, 'revision'> & {
  targetId: string
  revision: string | null
}
export type ResourceTargetStatus = 'synced' | 'outdated' | 'missing' | 'error'
export type TargetSyncDetail = {
  sharedPath?: string
  action?: 'add' | 'overwrite'
  path?: string
  plugins?: string[]
}
export type TargetSyncStatus = {
  targetId: string
  statuses: Record<string, ResourceTargetStatus>
  details?: Record<string, TargetSyncDetail>
  extras?: SyncChange[]
  protected?: Extract<SyncNotice, { reason: 'protected' }>[]
  providedByPlugin?: Record<string, string[]>
  pluginConflicts?: Record<string, string[]>
  errors?: Record<string, string>
  drift?: Drift
  error?: string
}

export type GithubSource = {
  id: string
  url: string
  revision: string
  keys: string[]
}
export type GithubStatus = GithubSource & {
  status: 'current' | 'update' | 'error'
  latestRevision?: string
  error?: string
}
export type GithubPreview = Pick<Scan, 'candidates' | 'warnings'> & {
  url: string
  revision: string
}
export type GithubUpdatePreview = {
  revision: string
  token: string
  changes: {
    key: string
    action: 'add' | 'overwrite' | 'delete' | 'unlink' | 'link'
  }[]
  shared?: { token: string; message: string }
}
export type GithubSyncResult =
  | GithubSource
  | {
      conflict: { token: string; message: string }
    }
export type ResourceMeta = {
  description?: string
  author?: string
  version?: string
  mcpTransport?: string
  mcpEndpoint?: string
}
export type Overview = {
  workspacePath: string
  initialized: boolean
  profiles: Profile[]
  resources: Resource[]
  resourceRevisions: Record<string, string>
  resourceMeta: Record<string, ResourceMeta>
  resourceUpdatedAt?: Record<string, string>
  sources: GithubSource[]
  targets: Target[]
  drift: Drift[]
  mcpProtocolBaseline: string
}

export interface Api {
  capabilities: { request: object; response: Capabilities }
  'check-update': { request: object; response: UpdateCheckResult }
  overview: { request: { checkDrift?: boolean }; response: Overview }
  'sync-status': { request: object; response: TargetSyncStatus[] }
  scan: { request: { targetIds?: string[]; record?: boolean }; response: Scan }
  'list-scan-files': {
    request: { id: string }
    response: { files: string[] }
  }
  'read-scan-source': {
    request: { id: string; path?: string }
    response: {
      name: string
      content: string
      revision: string
      readOnly?: boolean
      binary?: boolean
    }
  }
  'save-scan-source': {
    request: { id: string; path?: string; revision: string; content: string }
    response: Scan & { updatedId?: string }
  }
  import: {
    request: { targetIds?: string[]; selections: Selection[] }
    response: Resource[]
  }
  'save-resource': {
    request: {
      resource: Resource
      replace?: boolean
      fromFile?: boolean
      revision?: string
    }
    response: Resource
  }
  'create-resource': { request: NewResource; response: Resource }
  'delete-resource': { request: { key: string }; response: { removed: true } }
  'set-profile': { request: Profile; response: Profile[] }
  'preview-sync': { request: SyncRequest; response: SyncPlan }
  'apply-sync': {
    request: SyncRequest & { revision: string }
    response: SyncPlan
  }
  'preview-bundle': { request: BundleRequest; response: BundlePlan }
  'apply-bundle': {
    request: BundleRequest & { revision: string }
    response: BundlePlan
  }
  'preview-github': { request: { url: string }; response: GithubPreview }
  'add-github': {
    request: { url: string; selections?: Selection[]; revision?: string }
    response: GithubSource
  }
  'check-github': { request: object; response: GithubStatus[] }
  'preview-github-update': {
    request: { id: string }
    response: GithubUpdatePreview
  }
  'sync-github': {
    request: { id: string; replaceShared?: string; token: string }
    response: GithubSyncResult
  }
}

export type ApiAction = keyof Api
export type SocketRequest = {
  id: string
  action: ApiAction
  payload: Api[ApiAction]['request']
}
export type SocketResponse =
  | { id: string; result: unknown }
  | { id: string; error: string }
  | { event: 'workspace-changed' }

export function resourcesMatch(left: Resource, right: Resource) {
  const normalize = (value: string) => value.normalize('NFC').toLowerCase()
  return (
    left.kind === right.kind &&
    (normalize(left.id) === normalize(right.id) ||
      normalize(left.name) === normalize(right.name))
  )
}

export function suggestedLocalSelections(
  candidates: ComparedCandidate[],
): Selection[] {
  const preferred: ComparedCandidate[] = []
  for (const candidate of candidates) {
    if (
      !canRecommendLocalImport(candidate) ||
      preferred.some((item) =>
        resourcesMatch(item.resource, candidate.resource),
      )
    )
      continue
    preferred.push(candidate)
  }
  return preferred.map(({ id }) => ({ id }))
}

export function canRecommendLocalImport(candidate: ComparedCandidate) {
  return (
    candidate.status !== 'same' &&
    !candidate.builtin &&
    !candidate.conflictWithRepository &&
    !candidate.bundledBy?.length &&
    !candidate.componentConflict?.length &&
    !candidate.componentAlternatives?.length
  )
}

function changeSignature(change: SyncChange): string {
  return JSON.stringify([
    change.action,
    change.kind,
    change.key,
    change.name,
    change.path,
    change.physicalPath,
    change.contentHash,
    change.detail,
    change.localRisk,
    change.affectedTargets,
  ])
}

export function isSubsetOfConfirmed(
  fresh: SyncChange[],
  confirmed: SyncChange[],
): boolean {
  const allowed = new Map<string, number>()
  for (const change of confirmed) {
    const signature = changeSignature(change)
    allowed.set(signature, (allowed.get(signature) ?? 0) + 1)
  }
  return fresh.every((change) => {
    const signature = changeSignature(change)
    const count = allowed.get(signature) ?? 0
    if (!change.contentHash || !count) return false
    allowed.set(signature, count - 1)
    return true
  })
}

// Two different MCP server entries can share one configuration file. Skills
// and instructions occupy a complete path, regardless of their logical key.
export function conflictingWrites(plans: SyncPlan[]) {
  const writes = new Map<string, string>()
  const conflicts = new Set<string>()
  for (const plan of plans) {
    for (const change of plan.changes) {
      const path = change.physicalPath ?? change.path
      const slot = JSON.stringify([
        path,
        ...(change.kind === 'plugin' || change.kind === 'mcp'
          ? [change.key]
          : []),
      ])
      const content = JSON.stringify([change.action, change.contentHash])
      if (writes.has(slot) && writes.get(slot) !== content) conflicts.add(path)
      writes.set(slot, content)
    }
  }
  return [...conflicts]
}
