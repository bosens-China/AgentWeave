import type { Resource } from '@agentweave/protocol'
import { sameContent } from '../../central/resource.js'
import { matchBuiltinMcpRule } from './builtin-rules.js'
import { readMcp } from '../mcp/mcp.js'
import { readPlugins } from '../plugin/plugins.js'
import { resolveTargets, targetFor } from '../targets.js'

export function isCodexBuiltinMcp(
  resource: Resource,
  builtinPlugins: Set<string>,
) {
  return Boolean(
    matchBuiltinMcpRule(resource, { targetId: 'codex', builtinPlugins }),
  )
}

export async function readCodexBuiltinMcps(home: string): Promise<Resource[]> {
  try {
    const target = targetFor(await resolveTargets({ home }), 'codex')
    const snapshot = await readMcp(target)
    const allMcps = [...snapshot.entries.values()].map(
      (entry) => entry.resource,
    )
    if (!allMcps.length) return []
    const needsPluginCheck = allMcps.some(
      (resource) => resource.kind === 'mcp' && resource.id === 'computer-use',
    )
    let builtinPlugins = new Set<string>()
    if (needsPluginCheck) {
      const plugins = await readPlugins(target)
      builtinPlugins = new Set(
        plugins.entries
          .filter(
            (entry) => 'managedBy' in entry && entry.managedBy === 'builtin',
          )
          .map((entry) => entry.resource.id),
      )
    }
    return allMcps.filter((resource) =>
      isCodexBuiltinMcp(resource, builtinPlugins),
    )
  } catch {
    return []
  }
}

export function matchesBuiltinMcp(
  resource: Resource,
  builtins: Resource[],
  targetId = '*',
) {
  return (
    builtins.some(
      (builtin) => resource.id === builtin.id && sameContent(resource, builtin),
    ) ||
    Boolean(
      matchBuiltinMcpRule(resource, {
        targetId,
        builtinPlugins: new Set(),
      })?.ignoreAcrossPlatforms,
    )
  )
}
