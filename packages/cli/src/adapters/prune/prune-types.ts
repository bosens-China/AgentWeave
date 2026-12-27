import type {
  PruneItem,
  PrunePlan,
  PruneRequest,
  SyncPolicy,
} from '@agentweave/protocol'
import type { FileOperation, NativeTarget, PluginOperation } from '../types.js'

export type PruneAction =
  | {
      kind: 'native-plugin'
      item: PruneItem
      target: NativeTarget
      pluginOp: PluginOperation
      codexAgentPaths?: string[]
    }
  | {
      kind: 'dir-plugin'
      item: PruneItem
      target: NativeTarget
    }
  | {
      kind: 'pi-plugins'
      items: PruneItem[]
      target: NativeTarget
      operations: FileOperation[]
    }
  | {
      kind: 'mcp-batch'
      items: PruneItem[]
      target: NativeTarget
      operations: FileOperation[]
    }
  | {
      kind: 'skill'
      item: PruneItem
      target?: NativeTarget
      shared: boolean
    }
  | {
      kind: 'instruction-blocks'
      items: PruneItem[]
      target: NativeTarget
      path: string
      entries: Array<{
        item: PruneItem
        blockId: string
        requiredPluginId?: string
      }>
    }

export type BuiltPrunePlan = {
  home: string
  repositoryRoot?: string
  output: PrunePlan
  actions: PruneAction[]
}

export type PruneOptions = PruneRequest & {
  home?: string
  repositoryRoot?: string
  resources: import('@agentweave/protocol').Resource[]
  syncPolicy?: SyncPolicy
}
