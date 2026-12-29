import type { ExternalAdapterConfig } from './adapter.js'
import type {
  InspectResult,
  PrunePlan,
  PruneRequest,
  PruneResult,
  SyncPolicy,
  SyncPolicyUpdateRequest,
} from './inspect-prune.js'
import type {
  BundlePlan,
  BundleRequest,
  Capabilities,
  GithubPreview,
  GithubSource,
  GithubStatus,
  GithubSyncResult,
  GithubUpdatePreview,
  NewResource,
  NpmAdapterSearchResult,
  NpmAdapterSort,
  NpmAdapterSource,
  Overview,
  Profile,
  Resource,
  ResourceKind,
  Scan,
  Selection,
  SyncPlan,
  SyncRequest,
  TargetSyncStatus,
  UpdateCheckResult,
} from './index.js'

export interface Api {
  capabilities: { request: object; response: Capabilities }
  'check-update': { request: object; response: UpdateCheckResult }
  overview: { request: { checkDrift?: boolean }; response: Overview }
  'sync-status': { request: object; response: TargetSyncStatus[] }
  scan: { request: { targetIds?: string[]; record?: boolean }; response: Scan }
  inspect: {
    request: { targetIds?: string[]; kinds?: ResourceKind[]; all?: boolean }
    response: InspectResult
  }
  'preview-prune': { request: PruneRequest; response: PrunePlan }
  'apply-prune': {
    request: PruneRequest & { revision: string }
    response: PruneResult
  }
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
  'read-resource': {
    request: { key: string }
    response: { resource: Resource; revision?: string }
  }
  'read-resource-file': {
    request: { key: string; path: string }
    response: { path: string; binary: boolean; content: string | null }
  }
  'save-resource-file': {
    request: { key: string; path: string; content: string; revision: string }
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
  'preview-github': {
    request: {
      url: string
      mode?: 'auto' | 'git' | 'release'
      ref?: string
      asset?: string
      subPath?: string
    }
    response: GithubPreview
  }
  'add-github': {
    request: {
      url: string
      mode?: 'auto' | 'git' | 'release'
      ref?: string
      asset?: string
      subPath?: string
      selections?: Selection[]
      revision?: string
    }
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
  'inspect-target-instructions': {
    request: { targetIds?: string[] }
    response: {
      files: TargetInstructionFileSnapshot[]
      extraRuleFiles: TargetExtraRuleFileSnapshot[]
      pluginRuleFiles: TargetPluginRuleFileSnapshot[]
    }
  }
  'preview-clean-instruction-blocks': {
    request: { items: CleanInstructionBlockTarget[] }
    response: {
      previews: CleanInstructionFilePreview[]
    }
  }
  'apply-clean-instruction-blocks': {
    request: { items: CleanInstructionBlockTarget[] }
    response: {
      cleaned: CleanInstructionFilePreview[]
    }
  }
  'inspect-plugin-cleanup': {
    request: { targetIds?: string[]; plugins?: string[] }
    response: PluginCleanupResult
  }
  'apply-plugin-cleanup': {
    request: { targetIds?: string[]; plugins?: string[]; dryRun?: boolean }
    response: PluginCleanupResult
  }
  'get-sync-policy': {
    request: object
    response: SyncPolicy
  }
  'update-sync-policy': {
    request: SyncPolicyUpdateRequest
    response: SyncPolicy
  }
}

export type PluginInstructionBlockStatus =
  | 'installed'
  | 'disabled'
  | 'orphaned'
  | 'unverified'

export type TargetInstructionPluginBlock = {
  blockId: string
  pluginName: string
  status: PluginInstructionBlockStatus
  content: string
  startLine: number
  endLine: number
}

export type TargetInstructionFileSnapshot = {
  targetId: string
  targetName: string
  path: string
  exists: boolean
  isOverride?: boolean
  managed: boolean
  rawContent: string
  personalContent?: string
  lineCount?: number
  byteLength?: number
  pluginBlocks: TargetInstructionPluginBlock[]
  error?: string
}

export type TargetExtraRuleFileSnapshot = {
  targetId: string
  targetName: string
  path: string
  kind: 'cursor-rule' | 'override'
  alwaysApply: true
  description?: string
  globs?: string
  lineCount: number
  byteLength: number
  rawContent: string
  error?: string
}

export type TargetPluginRuleFileSnapshot = {
  targetId: string
  targetName: string
  pluginName: string
  status: Exclude<PluginInstructionBlockStatus, 'orphaned'>
  path: string
  relativePath: string
  alwaysApply: boolean
  trigger?: string
  description?: string
  globs?: string
  lineCount: number
  byteLength: number
  rawContent: string
  error?: string
}

export type CleanInstructionBlockTarget = {
  targetId: string
  path: string
  blockId: string
}

export type CleanInstructionFilePreview = {
  targetId: string
  targetName: string
  path: string
  blockIds: string[]
  beforeText: string
  afterText: string
  willDeleteFile: boolean
}

export type PluginCleanupReason =
  | 'pi-old-package'
  | 'pending-record'
  | 'stale-temp'
  | 'occupied-empty-dir'

export type PluginCleanupCandidate = {
  id: string
  targetId: string
  targetName: string
  pluginName: string
  path: string
  reason: PluginCleanupReason
}

export type PluginCleanupOutcomeItem = PluginCleanupCandidate & {
  status: 'pending' | 'cleaned' | 'busy' | 'skipped'
  message?: string
}

export type PluginCleanupResult = {
  dryRun: boolean
  items: PluginCleanupOutcomeItem[]
  cleanedCount: number
  busyCount: number
  skippedCount: number
  warnings?: string[]
}

export type ApiAction = keyof Api
