import {
  ADAPTER_API_VERSION,
  definePlatformAdapter,
  type BuildInstallStep,
} from '@agentweave/protocol'
import {
  resolveEnvRoot,
  uninstallNativeCliPlugin,
} from '@agentweave/protocol/node'
import { join, resolve } from 'node:path'

export const claudeAdapter = definePlatformAdapter({
  apiVersion: ADAPTER_API_VERSION,
  id: 'claude',
  name: 'Claude Code',
  defaultBuildTarget: true,
  detect: {
    commands: ['claude'],
    paths: ['~/.claude'],
  },
  paths: {
    root: '~/.claude',
    skills: '~/.claude/skills',
    instructions: '~/.claude/CLAUDE.md',
    mcp: {
      path: '~/.claude.json',
      key: 'mcpServers',
      format: 'jsonc',
      variant: 'claude',
    },
    pluginDir: '~/.claude',
  },
  resolvePaths(home) {
    const resolvedHome = resolve(home)
    const root = resolveEnvRoot(resolvedHome, 'CLAUDE_CONFIG_DIR', '.claude')
    const mcpPath =
      root === join(resolvedHome, '.claude')
        ? join(resolvedHome, '.claude.json')
        : join(root, '.claude.json')
    return {
      root,
      skills: join(root, 'skills'),
      instructions: join(root, 'CLAUDE.md'),
      mcp: {
        path: mcpPath,
        key: 'mcpServers',
        format: 'jsonc',
        variant: 'claude',
      },
      pluginDir: root,
    }
  },
  build: {
    pluginSpec: {
      installDir: '~/.claude/plugins',
      manifestPath: '.claude-plugin/plugin.json',
      mcpPath: '.mcp.json',
      mcpVariant: 'claude',
      rootVariable: '${CLAUDE_PLUGIN_ROOT}',
      // Claude exposes CLAUDE_PLUGIN_DATA, not the portable PLUGIN_DATA name.
      supportsPluginData: false,
      supportsAgents: true,
      rulesFormat: 'none',
      hooksFormat: 'claude',
      hookToolAliases: {
        shell: 'Bash',
        file: 'Write|Edit|MultiEdit',
        read: 'Read',
        mcp: 'mcp__.*',
        web: 'WebFetch|WebSearch',
      },
    },
    buildMarketplace(ctx): Record<string, string> {
      if (!ctx.sources.length) return {}
      const prefix = ctx.sourcePrefix ?? ''
      const market = {
        name: ctx.marketName,
        owner: ctx.owner,
        description: ctx.description,
        ...(ctx.version && { version: ctx.version }),
        plugins: ctx.sources.map((source) => ({
          name: source.meta.name,
          source: `./${prefix}claude/${source.meta.name}`,
          description: source.meta.description ?? source.meta.name,
          ...(source.meta.version && { version: source.meta.version }),
        })),
      }
      return {
        '.claude-plugin/marketplace.json': `${JSON.stringify(market, null, 2)}\n`,
      }
    },
  },
  installer: {
    support: 'full',
    buildInstallPlan(ctx) {
      const steps: BuildInstallStep[] = [{ type: 'native-cli', cli: 'claude' }]
      const rulesStep = ctx.buildRulesFallbackStep()
      if (rulesStep) steps.push(rulesStep)
      return {
        method: 'native-cli',
        root: '~/.claude',
        detectCommands: ['claude'],
        detectPaths: ['~/.claude'],
        supported: true,
        steps,
      }
    },
    async uninstall(ctx) {
      const targetRoot = resolveEnvRoot(
        ctx.home,
        'CLAUDE_CONFIG_DIR',
        '.claude',
      )
      return uninstallNativeCliPlugin({
        cli: 'claude',
        targetName: 'Claude Code',
        targetRoot,
        instructionFiles: [join(targetRoot, 'CLAUDE.md')],
        home: ctx.home,
        pluginName: ctx.pluginName,
        dryRun: ctx.dryRun,
        mode: ctx.mode,
      })
    },
  },
  manage: {
    nativePluginKind: 'claude',
  },
})

export default claudeAdapter
