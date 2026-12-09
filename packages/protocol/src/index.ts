import type { McpTransport } from './mcp.js'
import type {
  ExternalAdapterConfig,
  ExternalAdapterDiagnostic,
  PluginFormat,
  PluginSupport,
} from './adapter.js'

export * from './mcp.js'
export * from './adapter.js'
export * from './build-manifest.js'

export type ResourceKind = 'skill' | 'mcp' | 'instructions' | 'plugin'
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
export type NpmAdapterSource = 'official' | 'community'
export type NpmAdapterSort = 'downloads' | 'updated' | 'relevance'
export type NpmAdapterSearchItem = {
  name: string
  version: string
  source: NpmAdapterSource
  description?: string
  author?: string
  date?: string
  homepage?: string
  npmUrl: string
  downloadsWeekly?: number
  downloadsMonthly?: number
  popularity?: number
  installed?: boolean
  installedId?: string
}
export type NpmAdapterSearchResult = {
  items: NpmAdapterSearchItem[]
  total: number
  hasMore: boolean
  nextFrom: number
}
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
  builtin?: boolean
  pluginSupport?: PluginSupport
  usesSharedSkills?: boolean
  adapterConfig?: ExternalAdapterConfig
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
export type RepositoryComparison = {
  version?: string
  versionRelation?: 'local-newer' | 'repo-newer' | 'same' | 'unknown'
  envVersionDifferences?: Array<{
    key: string
    local?: string
    repository?: string
  }>
}
export type ComparedCandidate = Candidate & {
  status: 'new' | 'same' | 'conflict'
  localChange?: 'added' | 'updated'
  contentHash: string
  description?: string
  author?: string
  version?: string
  conflictWithRepository?: boolean
  repositoryComparison?: RepositoryComparison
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
export type ResourceTargetStatus =
  | 'synced'
  | 'partial'
  | 'outdated'
  | 'missing'
  | 'error'
export function isPendingStatus(status: ResourceTargetStatus | undefined) {
  return status === 'missing' || status === 'outdated'
}
export type TargetSyncDetail = {
  componentIssues?: { key: string; name: string; reason: string }[]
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
  adapterDiagnostics?: ExternalAdapterDiagnostic[]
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
  'list-adapters': { request: object; response: ExternalAdapterConfig[] }
  'save-adapter': {
    request: { adapter: ExternalAdapterConfig }
    response: ExternalAdapterConfig
  }
  'install-adapter': {
    request: { from: string }
    response: ExternalAdapterConfig
  }
  'search-npm-adapters': {
    request: {
      query?: string
      source?: 'all' | NpmAdapterSource
      sort?: NpmAdapterSort
      from?: number
      size?: number
    }
    response: NpmAdapterSearchResult
  }
  'install-npm-adapter': {
    request: { packageName: string }
    response: ExternalAdapterConfig
  }
  'delete-adapter': { request: { id: string }; response: { removed: true } }
  'read-target-instructions': {
    request: { targetId: string }
    response: {
      targetId: string
      path?: string
      managed: boolean
      content: string
      rawContent: string
    }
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

export * from './operations.js'
