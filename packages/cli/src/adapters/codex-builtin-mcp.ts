import type { Resource } from '@agentweave/protocol'
import { sameContent } from '../central/resource.js'
import { readMcp } from './mcp.js'
import { readPlugins } from './plugins.js'
import { resolveTargets, targetFor } from './targets.js'

export function isCodexBuiltinMcp(
  resource: Resource,
  builtinPlugins: Set<string>,
) {
  const config = resource.config
  return (
    resource.kind === 'mcp' &&
    resource.id === 'computer-use' &&
    builtinPlugins.has('computer-use') &&
    config?.command ===
      './Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient' &&
    Array.isArray(config.args) &&
    config.args.length === 1 &&
    config.args[0] === 'mcp'
  )
}

export async function readCodexBuiltinMcps(home: string): Promise<Resource[]> {
  try {
    const target = targetFor(await resolveTargets({ home }), 'codex')
    const snapshot = await readMcp(target)
    const candidates = [...snapshot.entries.values()]
      .map((entry) => entry.resource)
      .filter((resource) =>
        isCodexBuiltinMcp(resource, new Set(['computer-use'])),
      )
    if (!candidates.length) return []
    const plugins = await readPlugins(target)
    const builtinPlugins = new Set(
      plugins.entries
        .filter(
          (entry) => 'managedBy' in entry && entry.managedBy === 'builtin',
        )
        .map((entry) => entry.resource.id),
    )
    if (!builtinPlugins.has('computer-use')) return []
    return candidates.filter((resource) =>
      isCodexBuiltinMcp(resource, builtinPlugins),
    )
  } catch {
    return []
  }
}

export function matchesBuiltinMcp(resource: Resource, builtins: Resource[]) {
  return builtins.some(
    (builtin) => resource.id === builtin.id && sameContent(resource, builtin),
  )
}
