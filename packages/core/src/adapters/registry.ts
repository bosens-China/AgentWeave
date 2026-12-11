import {
  PLATFORM_ADAPTERS,
  PLATFORM_ADAPTER_MAP,
  resolvePlatformAdapter,
} from '@agentweave/adapters'
import {
  definePlatformAdapter,
  type PlatformAdapter,
} from '@agentweave/protocol'
import type { UnifiedAdapter } from '../adapter.js'

export {
  PLATFORM_ADAPTERS,
  PLATFORM_ADAPTER_MAP,
  definePlatformAdapter,
  resolvePlatformAdapter,
  type PlatformAdapter,
}

export function platformAdapterToUnified(
  adapter: PlatformAdapter,
): UnifiedAdapter {
  return {
    ...(adapter.apiVersion !== undefined && { apiVersion: adapter.apiVersion }),
    id: adapter.id,
    name: adapter.name,
    root: adapter.paths.root,
    ...(adapter.paths.skills && { skills: adapter.paths.skills }),
    ...(adapter.paths.usesSharedSkills !== undefined && {
      usesSharedSkills: adapter.paths.usesSharedSkills,
    }),
    ...(adapter.paths.flatSkills !== undefined && {
      flatSkills: adapter.paths.flatSkills,
    }),
    ...(adapter.paths.instructions && {
      instructions: adapter.paths.instructions,
    }),
    ...(adapter.paths.instructionsLimit !== undefined && {
      instructionsLimit: adapter.paths.instructionsLimit,
    }),
    ...(adapter.paths.instructionsBlockId && {
      instructionsBlockId: adapter.paths.instructionsBlockId,
    }),
    ...(adapter.build?.privateDir && { privateDir: adapter.build.privateDir }),
    ...(adapter.installer?.support && {
      pluginSupport: adapter.installer.support,
    }),
    ...(adapter.build?.pluginSpec && { pluginSpec: adapter.build.pluginSpec }),
    ...(adapter.platformVersion && {
      platformVersion: adapter.platformVersion,
    }),
    ...(adapter.homepage && { homepage: adapter.homepage }),
    ...(adapter.paths.mcp && { mcp: adapter.paths.mcp }),
    ...(adapter.detect?.commands && {
      detectCommands: adapter.detect.commands,
    }),
    ...(adapter.detect?.paths && { detectPaths: adapter.detect.paths }),
    ...(adapter.build?.compile && {
      compile: adapter.build.compile as UnifiedAdapter['compile'],
    }),
    ...(adapter.build?.buildMarketplace && {
      buildMarketplace: adapter.build
        .buildMarketplace as UnifiedAdapter['buildMarketplace'],
    }),
    ...(adapter.installer?.buildInstallPlan && {
      buildInstallPlan: adapter.installer
        .buildInstallPlan as UnifiedAdapter['buildInstallPlan'],
    }),
    ...(adapter.installer?.uninstall && {
      uninstall: adapter.installer.uninstall,
    }),
    ...(adapter.manage?.discoverRemote && {
      discoverPlugin: adapter.manage
        .discoverRemote as UnifiedAdapter['discoverPlugin'],
    }),
    ...(adapter.manage?.readPlugins && {
      readPlugins: adapter.manage.readPlugins,
    }),
    ...(adapter.manage?.planPlugins && {
      planPlugins: adapter.manage.planPlugins,
    }),
  }
}

export const OFFICIAL_ADAPTERS: readonly UnifiedAdapter[] =
  PLATFORM_ADAPTERS.map(platformAdapterToUnified)

export const OFFICIAL_ADAPTER_MAP: Readonly<Record<string, UnifiedAdapter>> =
  Object.fromEntries(OFFICIAL_ADAPTERS.map((adapter) => [adapter.id, adapter]))

export function resolveOfficialAdapter(
  targetId: string,
): UnifiedAdapter | undefined {
  return OFFICIAL_ADAPTER_MAP[targetId]
}
