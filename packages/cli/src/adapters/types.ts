import type {
  AdapterBuildContext,
  CompileResult,
  CoreTree,
  MarketplaceBuildContext,
  PluginSource,
  TargetCompileSpec,
  UnifiedAdapter,
  createPortablePluginManifest,
  encodeJson,
  extractSkillEntries,
  readPluginSource,
} from '@agentweave/core'
import type {
  ExternalAdapterConfig,
  ExternalPluginSpec,
  PluginCleanupReason,
  PluginSupport,
  Resource,
  SyncPolicy,
  SyncRequest,
  SyncNotice,
  SyncChange,
  Target,
} from '@agentweave/protocol'

export type McpLocation = {
  path: string
  key: string
  format: 'jsonc' | 'toml'
  variant: string
}
export type NativePluginKind = 'codex' | 'claude' | 'cursor' | 'antigravity'
export type PluginLocation =
  | { kind: NativePluginKind; root: string }
  | { kind: 'custom'; root: string; spec: ExternalPluginSpec }
export type ExternalPluginSnapshot = {
  entries: (PluginEntry & { provided?: Resource[] })[]
  warnings: string[]
  unavailable?: Set<string>
  unreadableProtected?: SyncNotice[]
  warningSources?: { warning: string; pluginRoot: string; builtin?: boolean }[]
  state?: unknown
}
export type ExternalPluginHelpers = {
  readPluginSource?: typeof readPluginSource
  pathState: (path: string) => Promise<string | null>
  fingerprint: (value: unknown) => string
  readTree: (directory: string) => Promise<Tree>
}
export type ExternalPluginDriver = {
  pluginSupport?: Exclude<PluginSupport, 'none'>
  privateDir?: string
  readPlugins?: (ctx: {
    target: NativeTarget
    home: string
    validate: boolean
    helpers: ExternalPluginHelpers
  }) => Promise<ExternalPluginSnapshot>
  planPlugins?: (ctx: {
    target: NativeTarget
    home: string
    snapshot: ExternalPluginSnapshot
    desired: Map<string, Resource>
    selective: boolean
    deletedPluginIds?: Set<string>
    warnings: string[]
    helpers: ExternalPluginHelpers
  }) => Promise<SectionPlan>
  compile?: (
    source: PluginSource,
    ctx: AdapterBuildContext,
  ) => CompileResult | Promise<CompileResult>
  transformOverlay?: (
    overlay: CoreTree,
    source: PluginSource,
    target: TargetCompileSpec,
  ) => CoreTree | Promise<CoreTree>
  buildMarketplace?: (
    ctx: MarketplaceBuildContext,
  ) => Record<string, string> | Promise<Record<string, string>>
  buildInstallPlan?: UnifiedAdapter['buildInstallPlan']
  discoverPlugin?: (ctx: {
    files: Record<string, string>
    modes: Record<string, number>
    helpers: {
      toText: (base64: string) => string
      subtree: <T>(
        record: Record<string, T> | undefined,
        directory: string,
      ) => Record<string, T>
      encodeJson: typeof encodeJson
      extractSkills: typeof extractSkillEntries
      createPortableManifest: typeof createPortablePluginManifest
    }
  }) => Resource | Resource[] | null
}
export type TargetConfig = Pick<Target, 'id' | 'name'> & {
  root: string
  builtin?: boolean
  pluginSupport?: PluginSupport
  usesSharedSkills?: boolean
  privateSkills?: string
  skills?: string
  sharedSkills?: string[]
  flatSkills?: boolean
  instructions?: string
  instructionsPaths?: string[]
  instructionsLimit?: number
  instructionsBlockId?: string
  privateDir?: string
  mcp?: McpLocation
  plugin?: PluginLocation
  pluginDriver?: ExternalPluginDriver
  adapterConfig?: ExternalAdapterConfig
  detectCommands?: string[]
  detectPaths?: string[]
}
export type NativeTarget = TargetConfig &
  Target & { home: string; skills: string; sharedSkills: string[] }

export type Tree = {
  files: Record<string, string>
  modes?: Record<string, number>
}
export type FileOperation = Partial<Tree> & {
  path: string
  expected: string | null
  text?: string
  mode?: number
  verifyTree?: boolean
  beforeFingerprint?: string
  deferBusyDelete?: {
    targetId: string
    targetName: string
    pluginName: string
    reason: PluginCleanupReason
  }
}
export type ResourceEntry = {
  path: string
  expected: string | null
  resource: Resource
  updatedAt?: string
  physicalHash?: string
}
export type PluginEntry = ResourceEntry & {
  nativeId?: string
  enabled?: boolean
  managedBy?: 'builtin' | 'unverified-bundle' | 'account'
}
export type PluginOperation = {
  id: string
  payload?: Tree
  current?: PluginEntry
  beforeFingerprint: string
}
export type SectionPlan = {
  provided?: { plugin: string; resource: Resource; path?: string }[]
  codexAgents?: Record<string, Record<string, string>>
  notices?: SyncNotice[]
  aligned?: { id: string; path: string; local: string }[]
  changes: (SyncChange & {
    beforeHash?: string
    afterHash?: string
    afterPath?: string
  })[]
  operations: FileOperation[]
  pluginOperations?: PluginOperation[]
  skipped?: Record<string, string>
}
export type SyncBaselines = Record<string, { local: string; central: string }>
export type SyncOptions = SyncRequest & {
  home?: string
  repositoryRoot?: string
  baselines?: SyncBaselines
  resources: Resource[]
  builtinMcps?: Resource[]
  syncPolicy?: SyncPolicy
}
