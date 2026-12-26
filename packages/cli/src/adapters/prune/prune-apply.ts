import {
  DEFAULT_INSTRUCTION_BLOCK_ID,
  removeManagedBlock,
  type OperationProgressReporter,
  type PruneItem,
  type PruneResult,
} from '@agentweave/protocol'
import { lstat, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { errorMessage } from '../../errors.js'
import {
  applyFileOperations,
  assertParents,
  optional,
  underSyncLock,
} from '../files.js'
import { isInstructionFileEmpty } from '../instructions/instructions.js'
import { planMcp, readMcp } from '../mcp/mcp.js'
import { applyPluginOperations } from '../plugin/plugins.js'
import { openComponentLedger } from '../sync/ledger/component-ledger.js'
import { openSharedSkillsLedger } from '../sync/ledger/shared-skills-ledger.js'
import { buildPrunePlan } from './prune-plan.js'
import type { PruneOptions } from './prune-types.js'

const PLUGIN_BLOCK_PREFIX = `${DEFAULT_INSTRUCTION_BLOCK_ID}:`

async function removeSymlinkOrJunction(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String(error.code)
        : ''
    if (code === 'ENOENT') return
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EISDIR')) {
      await rmdir(path)
      return
    }
    throw error
  }
}

async function deleteSkillPath(home: string, path: string): Promise<void> {
  await assertParents(home, path)
  const info = await optional(lstat, path)
  if (!info) return
  if (info.isSymbolicLink()) {
    await removeSymlinkOrJunction(path)
    return
  }
  await rm(path, { recursive: true, force: true })
}

export async function previewPrune(options: PruneOptions) {
  return (await buildPrunePlan(options)).output
}

export async function applyPrune({
  revision,
  onProgress,
  ...options
}: PruneOptions & {
  revision: string
  onProgress?: OperationProgressReporter
}): Promise<PruneResult> {
  const home = resolve(options.home ?? homedir())
  if (typeof revision !== 'string' || !revision) {
    throw new Error('请先预览并确认本次清理。')
  }
  return underSyncLock(home, async () => {
    const built = await buildPrunePlan({ ...options, home })
    if (built.output.revision !== revision) {
      throw new Error('清理预览已过期，请重新预览。')
    }

    const removed: PruneItem[] = []
    const failed: Array<PruneItem & { error: string }> = []
    const warnings = [...built.output.warnings]
    const nativePluginRanTargets = new Set<string>()
    const failedPlugins = new Set<string>()
    const markPluginFailed = (targetId: string, pluginId: string) => {
      failedPlugins.add(`${targetId}:${pluginId.toLowerCase()}`)
    }
    const ledgers = new Map<
      string,
      Awaited<ReturnType<typeof openComponentLedger>>
    >()
    const getLedger = async (targetId: string) => {
      let ledger = ledgers.get(targetId)
      if (!ledger) {
        ledger = await openComponentLedger(home, targetId)
        ledgers.set(targetId, ledger)
      }
      return ledger
    }
    const sharedLedger = await openSharedSkillsLedger(home)

    for (const action of built.actions) {
      if (action.kind === 'native-plugin') {
        try {
          await applyPluginOperations(action.target, [action.pluginOp], {
            onProgress,
          })
          nativePluginRanTargets.add(action.target.id)
          for (const agentPath of action.codexAgentPaths ?? []) {
            await assertParents(home, agentPath)
            await rm(agentPath, { force: true })
          }
          const ledger = await getLedger(action.target.id)
          ledger.records.delete(action.item.key)
          removed.push(action.item)
        } catch (error) {
          markPluginFailed(action.target.id, action.item.id)
          failed.push({ ...action.item, error: errorMessage(error) })
        }
      } else if (action.kind === 'dir-plugin') {
        try {
          await assertParents(home, action.item.path)
          const info = await optional(lstat, action.item.path)
          if (info?.isSymbolicLink()) {
            await removeSymlinkOrJunction(action.item.path)
          } else if (info) {
            await rm(action.item.path, { recursive: true, force: true })
          }
          const ledger = await getLedger(action.target.id)
          ledger.records.delete(action.item.key)
          removed.push(action.item)
        } catch (error) {
          markPluginFailed(action.target.id, action.item.id)
          failed.push({ ...action.item, error: errorMessage(error) })
        }
      } else if (action.kind === 'pi-plugins') {
        try {
          if (action.operations.length) {
            await applyFileOperations(home, action.operations, {
              warnings,
              targetId: action.target.id,
              targetName: action.target.name,
            })
          }
          const ledger = await getLedger(action.target.id)
          for (const item of action.items) {
            ledger.records.delete(item.key)
            removed.push(item)
          }
        } catch (error) {
          const msg = errorMessage(error)
          for (const item of action.items) {
            markPluginFailed(action.target.id, item.id)
            failed.push({ ...item, error: msg })
          }
        }
      } else if (action.kind === 'mcp-batch') {
        try {
          let operations = action.operations
          if (nativePluginRanTargets.has(action.target.id)) {
            const deleteIds = new Set(action.items.map((item) => item.id))
            const fresh = await readMcp(action.target)
            operations = planMcp(
              action.target,
              fresh,
              new Map(),
              (entry) => deleteIds.has(entry.resource.id),
              warnings,
            ).operations
          }
          if (operations.length) {
            await applyFileOperations(home, operations, {
              warnings,
              targetId: action.target.id,
              targetName: action.target.name,
            })
          }
          const ledger = await getLedger(action.target.id)
          for (const item of action.items) {
            ledger.records.delete(item.key)
            removed.push(item)
          }
        } catch (error) {
          const msg = errorMessage(error)
          for (const item of action.items) failed.push({ ...item, error: msg })
        }
      } else if (action.kind === 'skill') {
        try {
          await deleteSkillPath(home, action.item.path)
          if (action.shared) {
            sharedLedger.drop(action.item.id)
          } else if (action.target) {
            const ledger = await getLedger(action.target.id)
            ledger.records.delete(action.item.key)
          }
          removed.push(action.item)
        } catch (error) {
          failed.push({ ...action.item, error: errorMessage(error) })
        }
      } else if (action.kind === 'instruction-blocks') {
        const runnable = []
        for (const entry of action.entries) {
          if (
            entry.requiredPluginId &&
            failedPlugins.has(`${action.target.id}:${entry.requiredPluginId}`)
          ) {
            failed.push({
              ...entry.item,
              error: `所属插件 ${entry.requiredPluginId} 卸载失败，已跳过删除其规则区块`,
            })
          } else {
            runnable.push(entry)
          }
        }
        if (!runnable.length) continue
        try {
          await assertParents(home, action.path)
          const info = await optional(lstat, action.path)
          if (info?.isSymbolicLink()) {
            throw new Error(`拒绝通过符号链接修改全局规则文件：${action.path}`)
          }
          const raw = await optional((p) => readFile(p, 'utf8'), action.path)
          if (raw !== null) {
            let next = raw
            for (const entry of runnable) {
              const res = removeManagedBlock(next, entry.blockId)
              if (res.found) next = res.text
            }
            if (isInstructionFileEmpty(action.path, next)) {
              await rm(action.path, { force: true })
            } else {
              await writeFile(action.path, next, 'utf8')
            }
          }
          const ledger = await getLedger(action.target.id)
          for (const entry of runnable) {
            if (entry.blockId.startsWith(PLUGIN_BLOCK_PREFIX)) {
              const pluginName = entry.blockId.slice(PLUGIN_BLOCK_PREFIX.length)
              ledger.records.delete(`instructions:plugin:${pluginName}`)
            }
          }
          removed.push(...runnable.map((entry) => entry.item))
        } catch (error) {
          const msg = errorMessage(error)
          for (const entry of runnable) {
            failed.push({ ...entry.item, error: msg })
          }
        }
      }
    }

    const ledgerOps = [
      ...[...ledgers.values()]
        .map((ledger) => ledger.operation())
        .filter((op): op is NonNullable<typeof op> => Boolean(op)),
      ...[sharedLedger.operation()].filter((op): op is NonNullable<typeof op> =>
        Boolean(op),
      ),
    ]
    if (ledgerOps.length) {
      await applyFileOperations(home, ledgerOps, { warnings })
    }

    return {
      dryRun: false,
      targets: built.output.targets,
      unifiedSharedPool: built.output.unifiedSharedPool,
      removed,
      failed,
      skipped: built.output.skipped,
      warnings: [...new Set(warnings)],
    }
  })
}
