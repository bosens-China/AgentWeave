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

export type PluginSupport = 'full' | 'partial' | 'none'

export type ExternalPluginRulesFormat = 'none' | 'antigravity' | 'cursor-mdc'

export type ExternalPluginSpec = {
  installDir: string
  manifestPath?: string
  mcpPath?: string
  mcpVariant?: ExternalMcpVariant
  rootVariable?: string
  supportsAgents?: boolean
  rulesFormat?: ExternalPluginRulesFormat
  allowedManifestFields?: string[]
  privateDir?: string
  mergeManifest?: boolean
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

export type AgentWeaveSourceConfig = {
  outDir?: string
  targets?: string[]
  marketplace?: MarketplaceConfig
  copy?: CopyRule[]
  exclude?: ExcludeRule[]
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
