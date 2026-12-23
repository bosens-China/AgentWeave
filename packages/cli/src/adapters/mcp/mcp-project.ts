import type { Resource } from '@agentweave/protocol'
import { sameContent } from '../../central/resource.js'
import { decodeServer, encodeServer, type McpTarget } from './mcp-format.js'

export function matchesProjectedMcp(
  source: Resource,
  local: Resource,
  readerIds: readonly string[],
  resolveTarget: (id: string) => McpTarget | undefined,
): boolean {
  if (source.kind !== 'mcp' || local.kind !== 'mcp' || !readerIds.length)
    return false
  for (const id of readerIds) {
    const target = resolveTarget(id)
    if (!target?.mcp) return false
    try {
      const projected = decodeServer(encodeServer(source, target), target)
      if (!sameContent({ ...source, config: projected }, local)) return false
    } catch {
      return false
    }
  }
  return true
}
