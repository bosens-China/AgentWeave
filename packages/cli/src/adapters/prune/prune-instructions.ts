import {
  DEFAULT_INSTRUCTION_BLOCK_ID,
  removeManagedBlock,
  type PruneItem,
} from '@agentweave/protocol'
import { inspectTargetInstructions } from '../instructions/inspect.js'
import { isInstructionFileEmpty } from '../instructions/instructions.js'
import type { NativeTarget } from '../types.js'
import type { FilterMatcher } from './prune-target.js'
import type { PruneAction } from './prune-types.js'

export async function planPruneTargetInstructions({
  home,
  repositoryRoot,
  target,
  prunedPluginIds,
  instructionsAllowed = true,
  matchesFilter,
  items,
  actions,
}: {
  home: string
  repositoryRoot?: string
  target: NativeTarget
  prunedPluginIds: Set<string>
  instructionsAllowed?: boolean
  matchesFilter: FilterMatcher
  items: PruneItem[]
  actions: PruneAction[]
}) {
  if (!target.instructionsPaths?.length) return
  const { files } = await inspectTargetInstructions({
    home,
    repositoryRoot,
    targetIds: [target.id],
  })
  for (const file of files) {
    const orphanBlocks = file.pluginBlocks.filter(
      (b) =>
        b.status === 'orphaned' ||
        prunedPluginIds.has(b.pluginName.toLowerCase()),
    )
    const matchedBlocks = orphanBlocks.filter(
      (b) =>
        matchesFilter(
          'instructions',
          `instructions:${b.blockId}`,
          `instructions:plugin:${b.pluginName}`,
        ) || matchesFilter('plugin', `plugin:${b.pluginName}`),
    )
    const prunePersonal =
      !instructionsAllowed &&
      file.managed &&
      matchesFilter('instructions', 'instructions:agents')
    if (!matchedBlocks.length && !prunePersonal) continue
    const personalBlockId =
      target.instructionsBlockId ?? DEFAULT_INSTRUCTION_BLOCK_ID
    let simulated = file.rawContent
    for (const b of matchedBlocks) {
      const res = removeManagedBlock(simulated, b.blockId)
      if (res.found) simulated = res.text
    }
    if (prunePersonal) {
      const res = removeManagedBlock(simulated, personalBlockId)
      if (res.found) simulated = res.text
    }
    const willDeleteFile = isInstructionFileEmpty(file.path, simulated)
    const entries: Array<{
      item: PruneItem
      blockId: string
      requiredPluginId?: string
    }> = matchedBlocks.map((b) => {
      const item: PruneItem = {
        targetId: target.id,
        targetName: target.name,
        kind: 'instructions',
        key: `instructions:${b.blockId}`,
        id: b.blockId,
        name: `${b.pluginName} 规则区块`,
        path: file.path,
        reason: 'orphaned-rule-block',
        blockId: b.blockId,
        willDeleteFile,
      }
      return {
        item,
        blockId: b.blockId,
        ...(b.status !== 'orphaned' && {
          requiredPluginId: b.pluginName.toLowerCase(),
        }),
      }
    })
    if (prunePersonal) {
      entries.push({
        item: {
          targetId: target.id,
          targetName: target.name,
          kind: 'instructions',
          key: 'instructions:agents',
          id: 'agents',
          name: '全局规则 (AGENTS.md)',
          path: file.path,
          reason: 'excluded',
          blockId: personalBlockId,
          willDeleteFile,
        },
        blockId: personalBlockId,
      })
    }
    const fileItems = entries.map((e) => e.item)
    items.push(...fileItems)
    actions.push({
      kind: 'instruction-blocks',
      items: fileItems,
      target,
      path: file.path,
      entries,
    })
  }
}
