import {
  pluginInstructionBlockId,
  type BuildInstallStep,
  type BuildTargetInstallPlan,
  type ExternalMcpVariant,
} from '@agentweave/protocol'
import { warnPluginData } from './plugin-data.js'
import type { UnifiedAdapter } from '../adapter.js'
import { resolveOfficialAdapter } from '../adapters/registry.js'
import { encodeStandardMcpForVariant } from '../mcp.js'
import { formatRulesForInstructionBlock } from '../source/source.js'
import type { BuildTargetPlugin, PluginSource } from '../types.js'

export function buildEncodedMcpEntries(
  source: PluginSource,
  variant: ExternalMcpVariant,
  targetId: string,
  warnings: string[],
): Record<string, Record<string, unknown>> {
  const entries: Record<string, Record<string, unknown>> = {}
  for (const server of source.mcps) {
    try {
      entries[server.id] = encodeStandardMcpForVariant(
        server.id,
        server.config,
        variant,
        { targetId },
      )
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      warnings.push(
        `${source.meta.name} / MCP ${server.id} → ${targetId}：${msg}`,
      )
    }
  }
  if (JSON.stringify(entries).includes('${PLUGIN_DATA}')) {
    warnPluginData(source.meta.name, targetId, warnings)
  }
  return entries
}

export function buildMcpMergeStep(
  source: PluginSource,
  adapter: Pick<UnifiedAdapter, 'id' | 'name' | 'mcp'>,
  warnings: string[],
): BuildInstallStep | null {
  if (!source.mcps.length || !adapter.mcp) return null
  if (adapter.mcp.format === 'toml') {
    warnings.push(
      `${source.meta.name} → ${adapter.name}：独立安装器暂不支持声明式合并 TOML MCP，请手动配置 ${adapter.mcp.path}`,
    )
    return null
  }
  const entries = buildEncodedMcpEntries(
    source,
    adapter.mcp.variant ?? 'standard',
    adapter.id,
    warnings,
  )
  if (!Object.keys(entries).length) return null
  return {
    type: 'merge-json',
    path: adapter.mcp.path,
    key: adapter.mcp.key ?? 'mcpServers',
    entries,
  }
}

export function buildRulesFallbackStep(
  source: PluginSource,
  adapter: Pick<UnifiedAdapter, 'instructions' | 'pluginSpec'>,
): BuildInstallStep | null {
  if (!source.config.rules.fallbackToInstructions) return null
  if (!source.rules.length) return null
  const rulesFormat = adapter.pluginSpec?.rulesFormat ?? 'none'
  if (rulesFormat !== 'none') return null
  if (!adapter.instructions) return null

  const instructionPaths = (
    Array.isArray(adapter.instructions)
      ? adapter.instructions
      : [adapter.instructions]
  )
    .map((p) => p.trim())
    .filter(Boolean)
  if (!instructionPaths.length) return null

  const content = formatRulesForInstructionBlock(source.rules)
  if (!content) return null

  const path = instructionPaths[instructionPaths.length - 1]
  const overridePaths = instructionPaths.slice(0, -1)
  return {
    type: 'upsert-instruction-block',
    path,
    ...(overridePaths.length && { overridePaths }),
    blockId: pluginInstructionBlockId(source.meta.name),
    content,
  }
}

function warnDroppedFallbackRules(
  source: PluginSource,
  adapter: Pick<UnifiedAdapter, 'name' | 'instructions' | 'pluginSpec'>,
  steps: BuildInstallStep[],
  warnings: string[],
): void {
  if (!source.rules.length || !source.config.rules.fallbackToInstructions)
    return
  if ((adapter.pluginSpec?.rulesFormat ?? 'none') !== 'none') return
  if (steps.some((step) => step.type === 'upsert-instruction-block')) return
  if (!formatRulesForInstructionBlock(source.rules)) return
  const hasInstructionsPath = (
    Array.isArray(adapter.instructions)
      ? adapter.instructions
      : adapter.instructions
        ? [adapter.instructions]
        : []
  ).some((p) => p.trim().length > 0)
  const ruleNames = source.rules.map((r) => r.filename).join('、')
  warnings.push(
    hasInstructionsPath
      ? `${source.meta.name} → ${adapter.name}：该平台不支持插件级规则且未生成全局规则区块安装步骤，构建产物不会包含 rules（${ruleNames}）`
      : `${source.meta.name} → ${adapter.name}：该平台不支持插件级规则且未配置全局规则路径，构建产物不会包含 rules（${ruleNames}）`,
  )
}

function asUnifiedAdapter(plugin: BuildTargetPlugin): UnifiedAdapter {
  return plugin as UnifiedAdapter
}

export async function resolveTargetInstallPlan(
  targetId: string,
  source: PluginSource,
  plugin: BuildTargetPlugin | undefined,
  warnings: string[],
): Promise<BuildTargetInstallPlan> {
  const resolvedPlugin = plugin ?? resolveOfficialAdapter(targetId)

  if (!resolvedPlugin) {
    return {
      targetName: targetId,
      method: 'unsupported',
      supported: false,
      unsupportedReason: `目标平台「${targetId}」未提供声明式安装信息`,
      steps: [],
    }
  }

  const adapter = asUnifiedAdapter(resolvedPlugin)
  const commonMeta = {
    targetName: adapter.name,
    ...(adapter.root && { root: adapter.root }),
    ...(adapter.detectCommands?.length && {
      detectCommands: [...adapter.detectCommands],
    }),
    ...(adapter.detectPaths?.length && {
      detectPaths: [...adapter.detectPaths],
    }),
  }

  // 1. Explicit adapter-provided declarative install plan
  if (typeof adapter.buildInstallPlan === 'function') {
    const custom = await adapter.buildInstallPlan({
      source,
      pluginName: source.meta.name,
      warnings,
      buildMcpStep: () => buildMcpMergeStep(source, adapter, warnings),
      buildRulesFallbackStep: () => buildRulesFallbackStep(source, adapter),
    })
    const steps = [...custom.steps]
    // For partial adapters with MCP config, automatically append MCP merge step if not already present.
    if (
      custom.supported &&
      adapter.pluginSupport === 'partial' &&
      source.mcps.length &&
      adapter.mcp &&
      !steps.some(
        (step) => step.type === 'merge-json' && step.path === adapter.mcp!.path,
      )
    ) {
      const mcpStep = buildMcpMergeStep(source, adapter, warnings)
      if (mcpStep) steps.push(mcpStep)
    }
    if (custom.supported) {
      warnDroppedFallbackRules(source, adapter, steps, warnings)
    } else if (custom.unsupportedReason) {
      warnings.push(
        `${source.meta.name} → ${adapter.name}：${custom.unsupportedReason}`,
      )
    }
    return {
      ...commonMeta,
      ...custom,
      steps,
    }
  }

  // 2. Full declarative plugin directory (`pluginSpec.installDir`)
  if (adapter.pluginSpec?.installDir) {
    const baseDir = adapter.pluginSpec.installDir.replace(/\/+$/u, '')
    const steps: BuildInstallStep[] = [
      {
        type: 'copy-dir',
        to: `${baseDir}/{{pluginName}}`,
      },
    ]
    const rulesStep = buildRulesFallbackStep(source, adapter)
    if (rulesStep) steps.push(rulesStep)
    warnDroppedFallbackRules(source, adapter, steps, warnings)
    return {
      ...commonMeta,
      method: 'package',
      supported: true,
      steps,
    }
  }

  // 3. Platforms without standalone plugin packages (`pluginSupport: 'none'` or unset)
  //    are intentionally NOT unpacked by `@agentweave/install`; users should sync
  //    individual Skills / MCPs via AgentWeave management (Web / CLI) instead.
  if (adapter.pluginSupport !== 'partial') {
    const reason = `${adapter.name} 不支持独立插件包，无法通过 @agentweave/install 安装，请使用 AgentWeave 管理端（Web/CLI）按需同步其中的 Skills / MCP`
    warnings.push(`${source.meta.name} → ${adapter.name}：${reason}`)
    return {
      ...commonMeta,
      method: 'unsupported',
      supported: false,
      unsupportedReason: reason,
      steps: [],
    }
  }

  // 4. Adapter with custom compile/partial logic that did not provide `buildInstallPlan`
  const reason =
    '该平台插件未声明 buildInstallPlan 安装元数据，无法由独立安装器 CLI 消费安装'
  warnings.push(`${source.meta.name} → ${adapter.name}：${reason}`)
  return {
    ...commonMeta,
    method: 'unsupported',
    supported: false,
    unsupportedReason: reason,
    steps: [],
  }
}
