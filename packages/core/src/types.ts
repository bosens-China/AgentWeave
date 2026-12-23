import type {
  AgentWeaveSourceConfig,
  CopyRule,
  ExcludeRule,
  ExternalMcpVariant,
  ExternalPluginAgentFormat,
  ExternalPluginHooksFormat,
  ExternalPluginRulesFormat,
  ExternalPluginSpec,
  MarketplaceConfig,
  MarketplaceOptions,
  RulesConfig,
  StandardHooksConfig,
} from '@agentweave/protocol'
import type {
  AdapterBuildContext,
  MarketplaceBuildContext,
  UnifiedAdapter,
} from './adapter.js'
import type { ResolvedPluginImport } from './compose/spec.js'

export type CoreTree = {
  files: Record<string, string>
  modes?: Record<string, number>
}

export type ResolvedCopyRule = {
  from: string
  to: string
  targets?: string[]
}

export type ResolvedExcludeRule = {
  pattern: string
  targets?: string[]
}

export type ResolvedMarketplaceConfig = MarketplaceOptions & {
  enabled: boolean
}

export type ResolvedRulesConfig = {
  fallbackToInstructions: boolean
}

export type PluginMeta = {
  id: string
  name: string
  version?: string
  protocolVersion?: number
  agentweave?: string
  description?: string
  author?: string | { name: string; email?: string; url?: string }
  homepage?: string
  repository?: string
  license?: string
  keywords?: string[]
  logo?: string
  displayName?: string
  category?: string
  suggestedPrompts?: string[]
  extra?: Record<string, unknown>
}

export type PluginSkillEntry = {
  id: string
  files: Record<string, string>
  modes?: Record<string, number>
}

export type PluginMcpEntry = {
  id: string
  config: Record<string, unknown>
}

export type PluginAgentEntry = {
  id: string
  filename: string
  content: string
}

export type PluginRuleEntry = {
  id: string
  filename: string
  content: string
}

export type TargetCompileSpec = {
  id: string
  name: string
  manifestPath: string
  manifestSchema?: string
  mcpPath: string
  mcpSchema?: string
  mcpVariant: ExternalMcpVariant
  rootVariable?: string
  dataVariable?: string
  supportsPluginData?: boolean
  supportsAgents: boolean
  agentFormat?: ExternalPluginAgentFormat
  rulesFormat: ExternalPluginRulesFormat
  hooksFormat: ExternalPluginHooksFormat
  hooksPath?: string
  hookToolAliases?: Record<string, string>
  allowedManifestFields?: string[]
  portableMcpTypes?: boolean
  privateDir?: string
  mergeManifest?: boolean
}

export type CompileServerHook = (input: {
  id: string
  config: Record<string, unknown>
  target: TargetCompileSpec
  warnings: string[]
}) => {
  config: Record<string, unknown>
  runtimeFiles?: CoreTree
}

export type CompileOptions = {
  encodeServer?: CompileServerHook
  transformOverlay?: (
    overlay: CoreTree,
    source: PluginSource,
    target: TargetCompileSpec,
  ) => CoreTree
}

export type CompileResult = {
  tree: CoreTree
  warnings: string[]
}

/**
 * Custom platform build adapter plugin (e.g. a third-party `agentweave-adapter-*` package).
 * Can supply a declarative `TargetCompileSpec` / `pluginSpec`, a `compile` function,
 * overlay transforms, or custom marketplace generators — and matches `defineAdapter(...)`.
 */
export type BuildTargetPlugin =
  | TargetCompileSpec
  | UnifiedAdapter
  | {
      id: string
      name: string
      privateDir?: string
      pluginSpec: ExternalPluginSpec
      transformOverlay?: (
        overlay: CoreTree,
        source: PluginSource,
        target: TargetCompileSpec,
      ) => CoreTree | Promise<CoreTree>
      buildMarketplace?: (
        ctx: MarketplaceBuildContext,
      ) => Record<string, string> | Promise<Record<string, string>>
    }
  | {
      id: string
      name: string
      privateDir?: string
      pluginSpec?: ExternalPluginSpec
      compile: (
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
    }

export type AgentWeaveConfig = Omit<
  AgentWeaveSourceConfig,
  'marketplace' | 'rules' | 'copy' | 'exclude'
> & {
  marketplace?: MarketplaceConfig
  rules?: RulesConfig
  copy?: CopyRule[]
  exclude?: ExcludeRule[]
  /** Extra target platform adapters/plugins (e.g. third-party npm packages) */
  adapters?: BuildTargetPlugin[]
  /** Optional plugin metadata defined directly in TS config (merged over plugin.json) */
  plugin?: Partial<Omit<PluginMeta, 'id'>>
}

export type ResolvedSourceConfig = {
  outDir: string
  targets: string[]
  explicitTargets: boolean
  marketplace: ResolvedMarketplaceConfig
  explicitMarketplace: boolean
  rules: ResolvedRulesConfig
  copy: ResolvedCopyRule[]
  exclude: ResolvedExcludeRule[]
  imports: ResolvedPluginImport[]
  prepare?: string
  adapters: BuildTargetPlugin[]
  plugin?: Partial<Omit<PluginMeta, 'id'>>
}

export type PluginSource = {
  config: ResolvedSourceConfig
  meta: PluginMeta
  skills: PluginSkillEntry[]
  mcps: PluginMcpEntry[]
  agents: PluginAgentEntry[]
  rules: PluginRuleEntry[]
  /** Portable runtime lifecycle hooks parsed from `hooks.json` */
  hooks?: StandardHooksConfig
  /** Platform-specific files (including hooks & platform-only files), keyed by targetId */
  platforms: Record<string, CoreTree>
  /** Shared non-dot plugin assets/scripts (e.g. bin/, scripts/, assets/, README.md) */
  assets?: CoreTree
  /** Optional local runtime files referenced by MCP servers */
  runtimeFiles?: CoreTree
  /** Non-fatal warnings emitted while scanning the plugin source directory */
  warnings?: string[]
}

export type SourceConfigInput =
  | AgentWeaveConfig
  | ResolvedSourceConfig
  | null
  | undefined
