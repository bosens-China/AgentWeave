import { PLATFORM_ADAPTERS } from '@agentweave/adapters'
import type {
  AdapterUninstallContext,
  AdapterUninstallResult,
  ExternalPluginSpec,
  PlatformAdapter,
} from '@agentweave/protocol'
import {
  assertSafePluginName,
  removeInstructionBlockFromFiles,
  removePluginDirectoryAt,
  resolveAntigravityRoot,
} from '@agentweave/protocol/node'
import { join, resolve } from 'node:path'

export type InstallerAdapter = {
  id: string
  name: string
  instructions?: string | string[]
  pluginSpec?: ExternalPluginSpec
  uninstall: (
    ctx: AdapterUninstallContext,
  ) => AdapterUninstallResult | Promise<AdapterUninstallResult>
}

async function expandTemplatePath(
  home: string,
  rawPath: string,
): Promise<string> {
  const resolvedHome = resolve(home)
  if (rawPath.includes('{{antigravityRoot}}')) {
    const agyRoot = await resolveAntigravityRoot(resolvedHome)
    return rawPath.replaceAll('{{antigravityRoot}}', agyRoot)
  }
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return join(resolvedHome, rawPath.slice(2))
  }
  return resolve(resolvedHome, rawPath)
}

function buildDefaultDirectoryUninstall(
  adapter: PlatformAdapter,
): InstallerAdapter['uninstall'] | null {
  const installDir = adapter.build?.pluginSpec?.installDir
  if (!installDir) return null
  return async (ctx) => {
    const safeName = assertSafePluginName(ctx.pluginName)
    const baseDir = await expandTemplatePath(ctx.home, installDir)
    const dirResult = await removePluginDirectoryAt(
      join(baseDir, safeName),
      safeName,
      ctx.dryRun,
    )
    const rulesFormat = adapter.build?.pluginSpec?.rulesFormat ?? 'none'
    if (rulesFormat !== 'none' || !adapter.paths.instructions) {
      return dirResult
    }
    const rawInstructions = Array.isArray(adapter.paths.instructions)
      ? adapter.paths.instructions
      : [adapter.paths.instructions]
    const resolvedInstructions = await Promise.all(
      rawInstructions.map((p) => expandTemplatePath(ctx.home, p)),
    )
    const blockResult = await removeInstructionBlockFromFiles(
      resolvedInstructions,
      safeName,
      ctx.dryRun,
    )
    return {
      found: dirResult.found || blockResult.found,
      paths: [...dirResult.paths, ...blockResult.paths],
      warnings: [...dirResult.warnings, ...blockResult.warnings],
      removedItems: [...dirResult.removedItems, ...blockResult.removedItems],
    }
  }
}

export const INSTALLER_ADAPTERS: readonly InstallerAdapter[] =
  PLATFORM_ADAPTERS.flatMap((adapter): InstallerAdapter[] => {
    const uninstall =
      adapter.installer?.uninstall ?? buildDefaultDirectoryUninstall(adapter)
    if (!uninstall) return []
    return [
      {
        id: adapter.id,
        name: adapter.name,
        ...(adapter.paths.instructions && {
          instructions: adapter.paths.instructions,
        }),
        ...(adapter.build?.pluginSpec && {
          pluginSpec: adapter.build.pluginSpec,
        }),
        uninstall,
      },
    ]
  })

export const INSTALLER_ADAPTER_MAP: Readonly<Record<string, InstallerAdapter>> =
  Object.fromEntries(INSTALLER_ADAPTERS.map((adapter) => [adapter.id, adapter]))

export function resolveInstallerAdapter(
  targetId: string,
): InstallerAdapter | undefined {
  return INSTALLER_ADAPTER_MAP[targetId]
}
