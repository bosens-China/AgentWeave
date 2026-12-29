import type { PluginFormat } from './adapter.js'
import type { TargetInstructionFileSnapshot } from './api.js'
import type {
  RepositoryComparison,
  ResourceKind,
  ScanIssue,
  Target,
} from './index.js'

export type ManagedOrigin = 'builtin' | 'account' | 'unverified-bundle'

export type UntrackedItem = {
  kind: ResourceKind
  key: string
  id: string
  name: string
  path: string
  reason:
    | 'not-in-store'
    | 'plugin-shadowed-skill'
    | 'orphaned-rule-block'
    | 'excluded'
  shared?: boolean
  isSymlink?: boolean
  shadowedByPlugin?: string
}

export type InspectItem = {
  id: string
  kind: ResourceKind
  resourceId: string
  name: string
  targetId: string
  readers: string[]
  physicalPath: string
  isSymlink?: boolean
  symlinkTarget?: string
  status: 'new' | 'conflict' | 'same'
  policyExcluded?: boolean
  policyExcludedTargets?: string[]
  managedBy?: ManagedOrigin
  builtin?: boolean
  version?: string
  description?: string
  author?: string
  format?: PluginFormat
  fileCount?: number
  filePaths?: string[]
  mcpTransport?: string
  mcpEndpoint?: string
  bundledBy?: string[]
  conflictWithRepository?: boolean
  repositoryComparison?: RepositoryComparison
  componentConflict?: string[]
  updatedAt?: string
  contentHash: string
}

export type GlobalHookCommand = {
  event: string
  command: string
  args?: string[]
  matcher?: string
  timeout?: number
  group?: string
  disabled?: boolean
}

export type GlobalHookSnapshot = {
  targetId: string
  targetName: string
  path: string
  exists: boolean
  format: 'json' | 'toml'
  events: string[]
  commandCount: number
  commands: GlobalHookCommand[]
  lineCount?: number
  rawContent?: string
  error?: string
}

export type PluginCapability =
  | 'skills'
  | 'mcp'
  | 'hooks'
  | 'rules'
  | 'agents'
  | 'commands'
  | 'pi-extension'

export type PluginTargetCapabilities = {
  targetId: string
  targetName: string
  installed: boolean
  capabilities: PluginCapability[]
  missingCapabilities: PluginCapability[]
  hookPaths?: string[]
}

export type PluginCapabilityGap = {
  pluginId: string
  pluginName: string
  allCapabilities: PluginCapability[]
  targets: PluginTargetCapabilities[]
  summary: string
}

export type InspectResult = {
  workspacePath: string
  targets: Pick<Target, 'id' | 'name' | 'usesSharedSkills' | 'pluginSupport'>[]
  items: InspectItem[]
  instructions: TargetInstructionFileSnapshot[]
  hooks: GlobalHookSnapshot[]
  capabilityGaps: PluginCapabilityGap[]
  issues: ScanIssue[]
  warnings: string[]
  filtered: { builtin: number; account: number }
}

export type PruneRequest = {
  targetIds?: string[]
  allTargets?: boolean
  kinds?: ResourceKind[]
  keys?: string[]
  cleanShared?: boolean
}

export type PruneItem = {
  targetId: string
  targetName: string
  kind: ResourceKind
  key: string
  id: string
  name: string
  path: string
  reason:
    | 'not-in-store'
    | 'plugin-shadowed-skill'
    | 'orphaned-rule-block'
    | 'excluded'
  shared?: boolean
  isSymlink?: boolean
  willDeleteFile?: boolean
  blockId?: string
}

export type PruneSkippedItem = {
  targetId: string
  kind: ResourceKind
  key: string
  name: string
  path: string
  reason:
    | 'builtin'
    | 'account'
    | 'unverified-bundle'
    | 'shared-in-use'
    | 'unparseable'
  message: string
}

export type PrunePlan = {
  dryRun: true
  targets: string[]
  unifiedSharedPool: boolean
  items: PruneItem[]
  skipped: PruneSkippedItem[]
  warnings: string[]
  revision: string
}

export type PruneResult = {
  dryRun: false
  targets: string[]
  unifiedSharedPool: boolean
  removed: PruneItem[]
  failed: Array<PruneItem & { error: string }>
  skipped: PruneSkippedItem[]
  warnings: string[]
}

export type SyncPolicyTargetRule = {
  exclude?: string[]
}

export type SyncPolicyResourceRule = {
  only?: string[]
}

export type SyncPolicy = {
  version: 1
  targets: Record<string, SyncPolicyTargetRule>
  resources: Record<string, SyncPolicyResourceRule>
}

export type SyncPolicyUpdateRequest =
  | {
      action: 'exclude-add' | 'exclude-remove'
      targetId: string
      entries: string[]
    }
  | {
      action: 'exclude-clear'
      targetId: string
    }
  | {
      action: 'only-set'
      resourceKey: string
      targets: string[]
    }
  | {
      action: 'only-clear'
      resourceKey: string
    }
