import type {
  BuildInstallStep,
  BuildTargetInstallPlan,
} from './build-manifest.js'
import type { PluginImport } from './composition.js'
import type { StandardHooksConfig } from './hooks.js'

export const ADAPTER_API_VERSION = 1 as const
export const SUPPORTED_ADAPTER_API_VERSIONS = [1] as const

export type AdapterPackageMeta = {
  /** Adapter protocol version implemented by this package (currently `1`). */
  adapterApi?: number
  /** Informational target platform version range (e.g. `">=0.5.0"`). */
  platformVersion?: string
}

export type PluginFormat =
  | 'codex'
  | 'portable'
  | 'claude'
  | 'cursor'
  | 'antigravity'

export type ExternalMcpVariant =
  | 'standard'
  | 'codex'
  | 'claude'
  | 'cursor'
  | 'antigravity'
  | 'opencode'
  | 'pi'

export type PluginSupport = 'full' | 'partial' | 'none'

export type ExternalPluginRulesFormat = 'none' | 'antigravity' | 'cursor-mdc'

export type ExternalPluginHooksFormat =
  | 'none'
  | 'codex'
  | 'claude'
  | 'cursor'
  | 'antigravity'
  | 'portable'

export type ExternalPluginAgentFormat = 'markdown' | 'codex-toml'

export type ExternalPluginSpec = {
  installDir: string
  manifestPath?: string
  manifestSchema?: string
  mcpPath?: string
  mcpSchema?: string
  mcpVariant?: ExternalMcpVariant
  rootVariable?: string
  /** Target-native variable name for `${PLUGIN_DATA}` (defaults to `${PLUGIN_DATA}` when `supportsPluginData` is true). */
  dataVariable?: string
  /** Host supplies `${PLUGIN_DATA}` (or `dataVariable`) at runtime. */
  supportsPluginData?: boolean
  supportsAgents?: boolean
  /** Output format for compiled agents (`markdown` by default; `codex-toml` emits managed `.toml` files). */
  agentFormat?: ExternalPluginAgentFormat
  rulesFormat?: ExternalPluginRulesFormat
  hooksFormat?: ExternalPluginHooksFormat
  hooksPath?: string
  /** Bare alias names mapped to native tool-name regexes, e.g. { shell: 'Bash' }. */
  hookToolAliases?: Record<string, string>
  allowedManifestFields?: string[]
  portableMcpTypes?: boolean
  privateDir?: string
  mergeManifest?: boolean
}

export type AdapterUninstallContext = {
  pluginName: string
  home: string
  dryRun: boolean
  /**
   * `'inspect'` for read-only installation status checks where uninstall-only
   * reminders or missing-CLI uninstall prerequisites should be omitted.
   * Defaults to `'uninstall'`.
   */
  mode?: 'inspect' | 'uninstall'
}

export type AdapterUninstallResult = {
  found: boolean
  paths: string[]
  warnings: string[]
  removedItems: string[]
}

export type CopyRule =
  | string
  | {
      from: string
      to?: string
      targets?: string[]
    }

export type ExcludeRule =
  | string
  | {
      pattern: string
      targets?: string[]
    }

export type MarketplaceLocation = 'outDir' | 'root'

export type MarketplaceOptions = {
  enabled?: boolean
  name?: string
  displayName?: string
  description?: string
  owner?: { name: string; email?: string; url?: string }
  category?: string
  /** Where to emit platform marketplace manifests: inside `outDir` (default) or at repository `root`. */
  location?: MarketplaceLocation
}

export type MarketplaceConfig = boolean | MarketplaceOptions

export type RulesOptions = {
  /** Fallback plugin `rules/*.md` into global instructions files on platforms without native plugin rules (default `true`). */
  fallbackToInstructions?: boolean
}

export type RulesConfig = boolean | RulesOptions

export type AgentWeaveSourceConfig = {
  outDir?: string
  targets?: string[]
  marketplace?: MarketplaceConfig
  rules?: RulesConfig
  copy?: CopyRule[]
  exclude?: ExcludeRule[]
  /** Upstream standard plugin repositories/directories composed at build time. */
  imports?: PluginImport[]
  /** Optional local preparation command executed when loading a local source directory. */
  prepare?: string
}

export type ExternalAdapterDiagnostic = {
  source: string
  id?: string
  error: string
}

export type ExternalAdapterMcpConfig = {
  path: string
  key?: string
  format?: 'jsonc' | 'toml'
  variant?: ExternalMcpVariant
}

export type ExternalAdapterConfig = {
  /** Adapter protocol version implemented by this adapter (defaults to `1`). */
  apiVersion?: number
  id: string
  name: string
  root: string
  skills?: string
  usesSharedSkills?: boolean
  flatSkills?: boolean
  instructions?: string | string[]
  instructionsLimit?: number
  instructionsBlockId?: string
  privateDir?: string
  pluginSupport?: PluginSupport
  pluginSpec?: ExternalPluginSpec
  entry?: string
  npmPackage?: string
  npmVersion?: string
  /** Informational target platform version range this adapter targets (e.g. `">=0.5.0"`). */
  platformVersion?: string
  /** Repository or documentation URL for troubleshooting compatibility. */
  homepage?: string
  mcp?: ExternalAdapterMcpConfig
  detectCommands?: string[]
  detectPaths?: string[]
}

export type AdapterTree = {
  files: Record<string, string>
  modes?: Record<string, number>
}

export type AdapterDetectConfig = {
  commands?: string[]
  paths?: string[]
}

export type AdapterPaths = {
  root: string
  skills?: string
  usesSharedSkills?: boolean
  privateSkills?: string
  sharedSkills?: string[]
  flatSkills?: boolean
  instructions?: string | string[]
  instructionsLimit?: number
  instructionsBlockId?: string
  mcp?: ExternalAdapterMcpConfig
  pluginDir?: string
}

export type AdapterPluginSourceLike = {
  meta: {
    id: string
    name: string
    version?: string
    description?: string
    category?: string
    displayName?: string
  }
  config?: {
    rules?: {
      fallbackToInstructions?: boolean
    }
  }
  skills: Array<{
    id: string
    files: Record<string, string>
    modes?: Record<string, number>
  }>
  mcps: Array<{
    id: string
    config: Record<string, unknown>
  }>
  agents: Array<{
    id: string
    filename: string
    content: string
  }>
  rules: Array<{
    id: string
    filename: string
    content: string
  }>
  hooks?: StandardHooksConfig
  platforms: Record<string, AdapterTree>
  assets?: AdapterTree
  runtimeFiles?: AdapterTree
  warnings?: string[]
}

export type AdapterCompileResultLike = {
  tree: AdapterTree
  warnings: string[]
}

export type AdapterMarketplaceContextLike = {
  marketName: string
  displayName: string
  description: string
  owner: { name: string; email?: string; url?: string }
  category?: string
  version?: string
  sourcePrefix?: string
  sources: AdapterPluginSourceLike[]
  outDir: string
}

export type AdapterInstallPlanContextLike = {
  source: AdapterPluginSourceLike
  pluginName: string
  warnings: string[]
  buildMcpStep: () => BuildInstallStep | null
  buildRulesFallbackStep: () => BuildInstallStep | null
}

export type AdapterBuildSlice = {
  pluginSpec?: ExternalPluginSpec
  privateDir?: string
  compile?: (
    source: AdapterPluginSourceLike,
    ctx: unknown,
  ) => AdapterCompileResultLike | Promise<AdapterCompileResultLike>
  buildMarketplace?: (
    ctx: AdapterMarketplaceContextLike,
  ) => Record<string, string> | Promise<Record<string, string>>
}

export type AdapterInstallerSlice = {
  support: PluginSupport
  buildInstallPlan?: (
    ctx: AdapterInstallPlanContextLike,
  ) =>
    | Omit<BuildTargetInstallPlan, 'targetName'>
    | Promise<Omit<BuildTargetInstallPlan, 'targetName'>>
  uninstall?: (
    ctx: AdapterUninstallContext,
  ) => AdapterUninstallResult | Promise<AdapterUninstallResult>
}

export type AdapterManageSlice = {
  nativePluginKind?: 'codex' | 'claude' | 'cursor' | 'antigravity'
  discoverRemote?: (ctx: {
    files: Record<string, string>
    modes: Record<string, number>
    helpers: {
      toText: (base64: string) => string
      subtree: <T>(
        record: Record<string, T> | undefined,
        directory: string,
      ) => Record<string, T>
    }
  }) => unknown
  readPlugins?: (...args: never[]) => Promise<unknown>
  planPlugins?: (...args: never[]) => Promise<unknown>
}

/**
 * Unified 4-slice pure-TS platform adapter contract consumed on demand by:
 * - `@agentweave/core` (`paths` + `build` + `installer.buildInstallPlan`)
 * - `@agentweave/install` (`paths` + `installer`)
 * - `@agentweave/cli` / Web (`paths` + `resolvePaths` + `build` + `installer` + `manage`)
 */
export type PlatformAdapter = {
  apiVersion?: number
  id: string
  name: string
  platformVersion?: string
  homepage?: string
  /** Include in default `agentweave-core build` targets when user omits `targets`. */
  defaultBuildTarget?: boolean
  detect?: AdapterDetectConfig
  paths: AdapterPaths
  resolvePaths?: (home: string) => AdapterPaths | Promise<AdapterPaths>
  build?: AdapterBuildSlice
  installer?: AdapterInstallerSlice
  manage?: AdapterManageSlice
}

export function definePlatformAdapter<T extends PlatformAdapter>(
  adapter: T,
): T {
  return adapter
}
