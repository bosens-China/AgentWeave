export const BUILD_MANIFEST_FILE = 'agentweave-build.json'
export const RELEASE_BUNDLE_FILE = 'agentweave-dist.tar.gz'
export const RELEASE_BUNDLE_SUFFIX = '.agentweave.tar.gz'
export const ARCHIVE_INDEX_FILE = '.agentweave-archive.json'
export const ARCHIVE_BLOBS_DIR = '.agentweave-blobs'
export const ARCHIVE_INDEX_VERSION = 1 as const
export const BUILD_MANIFEST_VERSION = 2 as const
export const DEDUPED_ARCHIVE_MANIFEST_VERSION = 3 as const
export const SUPPORTED_BUILD_MANIFEST_VERSIONS = [1, 2, 3] as const
export const INSTALL_API_VERSION = 1 as const
export const SUPPORTED_INSTALL_API_VERSIONS = [1] as const

export type ArchiveIndexEntry = {
  /** Lowercase hex SHA-256 of blob content stored at `.agentweave-blobs/<blob>`. */
  blob: string
  /** Optional POSIX file mode (omitted for default `0o644`; executable files use `0o755`). */
  mode?: number
}

export type ArchiveIndex = {
  version: typeof ARCHIVE_INDEX_VERSION
  entries: Record<string, ArchiveIndexEntry>
}
export const SUPPORTED_INSTALL_STEP_TYPES = [
  'native-cli',
  'copy-dir',
  'copy-files',
  'copy-skills',
  'merge-json',
  'register-json-array',
  'upsert-instruction-block',
] as const

/**
 * Declarative installation steps emitted by `@agentweave/core` at build time
 * and consumed by the standalone `@agentweave/install` CLI without needing
 * third-party platform adapter plugins installed on the user's machine.
 */
export type BuildInstallStep =
  | {
      type: 'native-cli'
      cli: 'codex' | 'claude'
    }
  | {
      type: 'copy-dir'
      /** Relative directory inside the built target folder (defaults to '.'). */
      from?: string
      /** Global destination path (supports `~/`, `{{antigravityRoot}}`, `{{pluginName}}`). */
      to: string
    }
  | {
      type: 'copy-files'
      /** Relative directory inside the built target folder containing individual files to install safely without wiping sibling user files. */
      from: string
      /** Global destination directory (supports `~/`, `{{codexRoot}}`, `{{antigravityRoot}}`, `{{pluginName}}`). */
      to: string
      /** Optional managed header prefix (e.g. `# managed-by: agentweave:<pluginName>`) used to protect user-authored sibling files and clean stale files on upgrade. */
      managedMarker?: string
    }
  | {
      type: 'copy-skills'
      /** Relative directory inside the built target folder containing `<skillId>/SKILL.md` (defaults to 'skills'). */
      from?: string
      /** Global destination skills directory (e.g. `~/.agents/skills`). */
      to: string
    }
  | {
      type: 'merge-json'
      /** Target JSON/JSONC file path under the user's home directory (supports `~/`). */
      path: string
      /** Top-level object key to merge entries into (e.g. `mcpServers` or `mcp`). */
      key: string
      /** Already target-encoded server entries ready to merge into `key`. */
      entries: Record<string, Record<string, unknown>>
    }
  | {
      type: 'register-json-array'
      /** Target JSON/JSONC file path under the user's home directory (supports `~/`). */
      path: string
      /** Top-level array key (e.g. `packages`). */
      key: string
      /** Path string to append if not already present (supports `~/` and `{{pluginName}}`). */
      value: string
    }
  | {
      type: 'upsert-instruction-block'
      /** Default global instructions file path under the user's home directory (supports `~/`). */
      path: string
      /** Optional higher-priority override paths checked before `path` (e.g. `~/.codex/AGENTS.override.md`). */
      overridePaths?: string[]
      /** Managed block identifier (e.g. `agentweave:<pluginName>`). */
      blockId: string
      /** Clean Markdown body placed inside the managed comment block. */
      content: string
    }

export type BuildInstallMethod =
  | 'native-cli'
  | 'package'
  | 'partial'
  | 'unpack'
  | 'unsupported'

export type BuildTargetInstallPlan = {
  targetName: string
  method: BuildInstallMethod
  root?: string
  detectCommands?: string[]
  detectPaths?: string[]
  supported: boolean
  unsupportedReason?: string
  steps: BuildInstallStep[]
}

export type BuildTargetSummary = {
  targetId: string
  pluginName?: string
  dir: string
  files: number
  /** Deterministic SHA-256 digest (`sha256-<hex>`) over all files in `dir` for installer integrity checks. */
  integrity?: string
  warnings: string[]
  install?: BuildTargetInstallPlan
}

export type BuildManifest = {
  version: (typeof SUPPORTED_BUILD_MANIFEST_VERSIONS)[number]
  /** Install step protocol version required by `@agentweave/install` (currently `1`). */
  installApiVersion?: number
  /** Standard plugin source protocol version used to compile this build. */
  protocolVersion?: number
  pluginName: string
  plugins?: string[]
  pluginVersion?: string
  sourceDir: string
  outDir: string
  marketplace?: boolean
  marketplaceLocation?: 'outDir' | 'root'
  marketplaceFiles?: string[]
  targets: BuildTargetSummary[]
}
