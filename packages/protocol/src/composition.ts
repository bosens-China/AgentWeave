import type { PortableHookEvent } from './hooks.js'

/**
 * Frozen standard plugin protocol baseline (`1` and `2` are both accepted as
 * the additive-only baseline; additive schema changes MUST NOT bump this
 * version so existing 0.7.x+ plugins and builders stay interoperable).
 */
export const PLUGIN_PROTOCOL_VERSION = 2 as const
export const SUPPORTED_PLUGIN_PROTOCOL_VERSIONS = [1, 2] as const

export const SOURCE_SNAPSHOT_DIR = '.agentweave-source' as const
export const COMPOSITION_LOCK_FILE = 'agentweave-lock.json' as const
export const COMPOSITION_LOCK_VERSION = 1 as const

export type ImportComponentFilter = {
  /** Select or exclude specific skill IDs (`true` targets all skills, `false` in `include` omits all). */
  skills?: string[] | boolean
  /** Select or exclude specific MCP server IDs (`true` targets all MCP servers). */
  mcps?: string[] | boolean
  /** Select or exclude specific rule IDs or filenames (`true` targets all rules). */
  rules?: string[] | boolean
  /** Select or exclude specific agent IDs or filenames (`true` targets all agents). */
  agents?: string[] | boolean
  /** Select or exclude specific hook lifecycle events (`true` targets all hooks). */
  hooks?: PortableHookEvent[] | boolean
}

export type ImportIncludeFilter = ImportComponentFilter
export type ImportExcludeFilter = ImportComponentFilter

export type RemoteImportChannelMode = 'auto' | 'release' | 'git'

export type PluginImportObject = {
  /**
   * Upstream plugin or skills repository source:
   * - GitHub shorthand with optional npm SemVer range or `#ref`: `'owner/repo'`, `'owner/repo@^1.2.0'`, `'owner/repo#main'`
   * - Full HTTPS/SSH/file Git URL: `'https://github.com/owner/repo.git'`
   * - Local relative directory path: `'../my-repo'` or `'./sub-plugin'`
   */
  source: string
  /** npm-compatible SemVer version or range (e.g. `'1.2.3'`, `'^1.2.0'`, `'~1.2.0'`, `'1.x'`). */
  version?: string
  /** Optional Git tag prefix for monorepo releases (e.g. `'vite-v'` to match `'vite-v4.1.0'`). */
  tagPrefix?: string
  /** Explicit Git branch, tag, or 40-char commit SHA when pinning non-SemVer refs. */
  ref?: string
  /** Optional subdirectory inside a Git repository. */
  dir?: string
  /** Target sub-plugin name when the upstream source defines multiple plugins. */
  plugin?: string
  /** Resolution channel preference (`'auto'` tries Release archive first, then Git source). */
  mode?: RemoteImportChannelMode
  /** Custom namespace under `_modules/<as>/` for isolated upstream root assets. */
  as?: string
  /** Strict allowlist filter: when specified, only the listed component kinds and IDs are imported. */
  include?: ImportIncludeFilter
  /** Denylist filter: excludes specific component kinds or IDs before merging into the host plugin. */
  exclude?: ImportExcludeFilter
}

export type PluginImport = string | PluginImportObject

export type AgentWeaveLocalConfig = {
  /** Local filesystem directory overrides keyed by upstream source identifier (e.g. `'owner/repo': '../repo'`). */
  overrides?: Record<string, string>
}

export type CompositionLockEntry = {
  /** Canonical upstream identifier. */
  source: string
  /** Requested SemVer range or ref specifier from `agentweave.config.*`. */
  requested: string
  /** Resolved remote channel (`'release'` prebuilt bundle or `'git'` source tree). */
  channel: 'release' | 'git'
  /** Resolved plugin version string if present. */
  version?: string
  /** Resolved Git tag or ref name (e.g. `'v1.2.0'`). */
  resolvedRef?: string
  /** Resolved 40-character Git commit SHA when available. */
  commit?: string
  /** Direct Release archive URL when resolved via `'release'`. */
  archiveUrl?: string
  /** Deterministic tree digest (`sha256-<hex>`) over the cached standard plugin snapshot. */
  integrity: string
}

export type CompositionLockFile = {
  version: typeof COMPOSITION_LOCK_VERSION
  imports: Record<string, CompositionLockEntry>
}

export type CompositionUpdateItem = {
  key: string
  source: string
  requested: string
  status: 'added' | 'updated' | 'unchanged' | 'local'
  channel: 'release' | 'git' | 'local'
  previousVersion?: string
  version?: string
  previousCommit?: string
  commit?: string
  integrity?: string
}

export type CompositionUpdateResult = {
  lockPath: string
  updated: boolean
  items: CompositionUpdateItem[]
}
