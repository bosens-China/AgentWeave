import type { PlatformAdapter } from '@agentweave/protocol'
import antigravityAdapter, {
  ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS,
} from './builtin/antigravity/index.js'
import claudeAdapter from './builtin/claude/index.js'
import codexAdapter, {
  CODEX_ALLOWED_MANIFEST_FIELDS,
} from './builtin/codex/index.js'
import {
  OWNERSHIP_FILE,
  buildPiPackageTree,
  stripOwnership,
  type PluginResource,
} from './extended/pi/shared.js'
import cursorAdapter, {
  CURSOR_ALLOWED_MANIFEST_FIELDS,
} from './builtin/cursor/index.js'
import piAdapter from './extended/pi/index.js'

export {
  ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS,
  CODEX_ALLOWED_MANIFEST_FIELDS,
  CURSOR_ALLOWED_MANIFEST_FIELDS,
  OWNERSHIP_FILE,
  antigravityAdapter,
  buildPiPackageTree,
  claudeAdapter,
  codexAdapter,
  cursorAdapter,
  piAdapter,
  stripOwnership,
  type PluginResource,
}

/**
 * Core built-in platforms included in default build targets (`adapters/builtin/`).
 */
export const BUILTIN_PLATFORM_ADAPTERS: readonly PlatformAdapter[] = [
  codexAdapter,
  claudeAdapter,
  cursorAdapter,
  antigravityAdapter,
]

/**
 * Official extended / limited-support platforms (`adapters/extended/`).
 */
export const EXTENDED_PLATFORM_ADAPTERS: readonly PlatformAdapter[] = [
  piAdapter,
]

/**
 * Single source of truth for all official AgentWeave platform adapters.
 * Core platforms live in `adapters/builtin/<id>/index.ts`;
 * official extended platforms live in `adapters/extended/<id>/index.ts`.
 */
export const PLATFORM_ADAPTERS: readonly PlatformAdapter[] = [
  ...BUILTIN_PLATFORM_ADAPTERS,
  ...EXTENDED_PLATFORM_ADAPTERS,
]

export const PLATFORM_ADAPTER_MAP: Readonly<Record<string, PlatformAdapter>> =
  Object.fromEntries(PLATFORM_ADAPTERS.map((adapter) => [adapter.id, adapter]))

export function resolvePlatformAdapter(
  targetId: string,
): PlatformAdapter | undefined {
  return PLATFORM_ADAPTER_MAP[targetId]
}

export const DEFAULT_BUILD_TARGET_IDS: readonly string[] =
  PLATFORM_ADAPTERS.filter((adapter) => adapter.defaultBuildTarget).map(
    (adapter) => adapter.id,
  )
