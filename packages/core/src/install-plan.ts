import type {
  BuildInstallStep,
  BuildTargetInstallPlan,
  ExternalMcpVariant,
} from '@agentweave/protocol'
import type { UnifiedAdapter } from './adapter.js'
import type { BuiltinTargetId } from './config.js'
import { encodeStandardMcpForVariant } from './mcp.js'
import type { BuildTargetPlugin, PluginSource } from './types.js'

const BUILTIN_INSTALL_META: Record<
  BuiltinTargetId,
  Omit<BuildTargetInstallPlan, 'steps'> & { steps: BuildInstallStep[] }
> = {
  codex: {
    targetName: 'Codex',
    method: 'native-cli',
    root: '~/.codex',
    detectCommands: ['codex'],
    detectPaths: ['~/.codex'],
    supported: true,
    steps: [{ type: 'native-cli', cli: 'codex' }],
  },
  claude: {
    targetName: 'Claude Code',
    method: 'native-cli',
    root: '~/.claude',
    detectCommands: ['claude'],
    detectPaths: ['~/.claude'],
    supported: true,
    steps: [{ type: 'native-cli', cli: 'claude' }],
  },
  cursor: {
    targetName: 'Cursor',
    method: 'package',
    root: '~/.cursor',
    detectCommands: ['cursor', 'cursor-agent'],
    detectPaths: ['~/.cursor'],
    supported: true,
    steps: [
      {
        type: 'copy-dir',
        to: '~/.cursor/plugins/local/{{pluginName}}',
      },
    ],
  },
  antigravity: {
    targetName: 'Antigravity',
    method: 'package',
    root: '{{antigravityRoot}}',
    detectCommands: ['antigravity', 'agy'],
    detectPaths: ['{{antigravityRoot}}'],
    supported: true,
    steps: [
      {
        type: 'copy-dir',
        to: '{{antigravityRoot}}/plugins/{{pluginName}}',
      },
    ],
  },
}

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

function asUnifiedAdapter(plugin: BuildTargetPlugin): UnifiedAdapter {
  return plugin as UnifiedAdapter
}

export async function resolveTargetInstallPlan(
  targetId: string,
  source: PluginSource,
  plugin: BuildTargetPlugin | undefined,
  warnings: string[],
): Promise<BuildTargetInstallPlan> {
  if (targetId in BUILTIN_INSTALL_META) {
    const builtin = BUILTIN_INSTALL_META[targetId as BuiltinTargetId]
    return {
      ...builtin,
      detectCommands: builtin.detectCommands
        ? [...builtin.detectCommands]
        : undefined,
      detectPaths: builtin.detectPaths ? [...builtin.detectPaths] : undefined,
      steps: builtin.steps.map((step) => ({ ...step })),
    }
  }

  if (!plugin) {
    return {
      targetName: targetId,
      method: 'unsupported',
      supported: false,
      unsupportedReason: `目标平台「${targetId}」未提供声明式安装信息`,
      steps: [],
    }
  }

  const adapter = asUnifiedAdapter(plugin)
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
    if (!custom.supported && custom.unsupportedReason) {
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
    return {
      ...commonMeta,
      method: 'package',
      supported: true,
      steps: [
        {
          type: 'copy-dir',
          to: `${baseDir}/{{pluginName}}`,
        },
      ],
    }
  }

  // 3. Unpack-only platform (`pluginSupport: 'none'` or no native plugin package)
  const hasUnpackTarget = Boolean(
    adapter.usesSharedSkills || adapter.skills || adapter.mcp || adapter.root,
  )
  if (hasUnpackTarget && adapter.pluginSupport !== 'partial') {
    const steps: BuildInstallStep[] = []
    if (source.skills.length) {
      const skillsTo = adapter.usesSharedSkills
        ? '~/.agents/skills'
        : adapter.skills
          ? adapter.skills.replace(/\/+$/u, '')
          : `${adapter.root!.replace(/\/+$/u, '')}/skills`
      steps.push({
        type: 'copy-skills',
        from: 'skills',
        to: skillsTo,
      })
    }
    const mcpStep = buildMcpMergeStep(source, adapter, warnings)
    if (mcpStep) steps.push(mcpStep)

    if (steps.length) {
      return {
        ...commonMeta,
        method: 'unpack',
        supported: true,
        steps,
      }
    }
    const reason = `${adapter.name} 无可安装的组件（Skills / MCP）`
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
