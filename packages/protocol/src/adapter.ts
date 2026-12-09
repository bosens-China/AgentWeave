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

export type MarketplaceOptions = {
  enabled?: boolean
  name?: string
  displayName?: string
  description?: string
  owner?: { name: string; email?: string; url?: string }
  category?: string
}

export type MarketplaceConfig = boolean | MarketplaceOptions

export type AgentWeaveSourceConfig = {
  outDir?: string
  targets?: string[]
  marketplace?: MarketplaceConfig
  copy?: CopyRule[]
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
  mcp?: ExternalAdapterMcpConfig
  detectCommands?: string[]
  detectPaths?: string[]
}
