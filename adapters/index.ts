import type { PlatformAdapter } from '@agentweave/protocol'
import antigravityAdapter, {
  ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS,
} from './antigravity/index.js'
import claudeAdapter from './claude/index.js'
import codexAdapter from './codex/index.js'
import cursorAdapter from './cursor/index.js'
import piAdapter from './pi/index.js'

export {
  ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS,
  antigravityAdapter,
  claudeAdapter,
  codexAdapter,
  cursorAdapter,
  piAdapter,
}

/**
 * Single source of truth for all official AgentWeave platform adapters.
 * Adding a new platform requires only creating `adapters/<id>/index.ts`
 * and registering it in this list.
 */
export const PLATFORM_ADAPTERS: readonly PlatformAdapter[] = [
  codexAdapter,
  claudeAdapter,
  cursorAdapter,
  antigravityAdapter,
  piAdapter,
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
