import type {
  OperationProgressReporter,
  SyncChange,
  SyncPlan,
} from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { cleanupVerifiedResidualsQuietly } from '@agentweave/protocol/node'
import { runProgressStep } from '../../service/progress.js'
import { applyFileOperations, fingerprint, underSyncLock } from '../files.js'
import { readMcp } from '../mcp/mcp.js'
import { applyPluginOperations } from '../plugin/plugins.js'
import { buildSyncPlan } from './sync-plan.js'
import type { SyncBaselines, SyncOptions } from '../types.js'

export async function inspectSyncPlan(
  options: SyncOptions,
): Promise<{ plan: SyncPlan; skipped: Record<string, string> }> {
  const built = await buildSyncPlan(options)
  return { plan: built.output, skipped: built.skipped }
}

export async function previewSync(options: SyncOptions): Promise<SyncPlan> {
  return (await buildSyncPlan(options)).output
}

export async function applySync({
  revision,
  recordBaselines,
  onProgress,
  ...options
}: SyncOptions & {
  revision: string
  onProgress?: OperationProgressReporter
  recordBaselines?: (
    updates: Record<string, SyncBaselines[string] | null>,
  ) => void
}): Promise<SyncPlan> {
  const home = resolve(options.home ?? homedir())
  if (typeof revision !== 'string' || !revision)
    throw new Error('请先预览并确认本次同步')
  return underSyncLock(home, async () => {
    const plan = await runProgressStep(
      onProgress,
      {
        phase: 'plan',
        targetId: options.targetId,
        message: '校验同步计划与目标状态',
      },
      () => buildSyncPlan({ ...options, home }),
    )
    if (revision !== plan.output.revision)
      throw new Error('预览已过期，请重新预览同步差异')
    let operations = plan.operations
    if (plan.pluginOperations.length) {
      const checkpoint = await plan.ledger.checkpoint()
      await applyFileOperations(home, [checkpoint])
      const mcpPath = plan.target.mcp?.path
      const includesMcp = operations.some(
        (operation) => operation.path === mcpPath,
      )
      const servers = includesMcp
        ? fingerprint((await readMcp(plan.target)).section)
        : undefined
      await applyPluginOperations(plan.target, plan.pluginOperations, {
        onProgress,
      })
      if (includesMcp) {
        const fresh = await buildSyncPlan({ ...options, home })
        const newServers = fingerprint((await readMcp(plan.target)).section)
        const fileChanges = (changes: SyncChange[]) =>
          changes.filter((change) => change.kind !== 'plugin')
        if (
          servers !== newServers ||
          fingerprint(fileChanges(plan.output.changes)) !==
            fingerprint(fileChanges(fresh.output.changes))
        ) {
          throw new Error('插件已同步，其他资源已变化，请重新预览。')
        }
        const updated = fresh.operations.find(
          (operation) => operation.path === mcpPath,
        )
        if (!updated) throw new Error('插件已同步，请重新预览 MCP 变更。')
        operations = operations.map((operation) =>
          operation.path === mcpPath ? updated : operation,
        )
      }
    }
    if (operations.length) {
      await runProgressStep(
        onProgress,
        {
          phase: 'step',
          targetId: plan.target.id,
          targetName: plan.target.name,
          message: `写入 ${plan.target.name} 配置与文件`,
        },
        () =>
          applyFileOperations(home, operations, {
            warnings: plan.output.warnings,
            targetId: plan.target.id,
            targetName: plan.target.name,
          }),
      )
    }
    if (plan.pluginOperations.length) {
      await applyFileOperations(home, [await plan.ledger.clearPending()])
    }
    recordBaselines?.(plan.updates)
    const quiet = await runProgressStep(
      onProgress,
      {
        phase: 'cleanup',
        targetId: plan.target.id,
        targetName: plan.target.name,
        message: '清理已核实的临时残留',
      },
      () => cleanupVerifiedResidualsQuietly(home),
    )
    if (quiet && quiet.busyCount > 0) {
      plan.output.warnings.push(
        `仍有 ${quiet.busyCount} 项旧插件或临时目录暂被占用，稍后可运行 agentweave plugin cleanup 清理。`,
      )
    }
    return plan.output
  })
}
