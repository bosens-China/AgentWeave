export const BUILD_MANIFEST_FILE = 'agentweave-build.json'
export const BUILD_MANIFEST_VERSION = 2 as const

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
  warnings: string[]
  install?: BuildTargetInstallPlan
}

export type BuildManifest = {
  version: 1 | 2
  pluginName: string
  plugins?: string[]
  pluginVersion?: string
  sourceDir: string
  outDir: string
  marketplace?: boolean
  targets: BuildTargetSummary[]
}
