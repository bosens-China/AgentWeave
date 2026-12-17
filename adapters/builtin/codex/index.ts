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

export const codexAdapter = definePlatformAdapter({
  apiVersion: ADAPTER_API_VERSION,
  id: 'codex',
  name: 'Codex',
  defaultBuildTarget: true,
  detect: {
    commands: ['codex'],
    paths: ['~/.codex'],
  },
  paths: {
    root: '~/.codex',
    skills: '~/.agents/skills',
    usesSharedSkills: true,
    instructions: ['~/.codex/AGENTS.override.md', '~/.codex/AGENTS.md'],
    mcp: {
      path: '~/.codex/config.toml',
      key: 'mcp_servers',
      format: 'toml',
      variant: 'codex',
    },
    pluginDir: '~/.codex',
  },
  resolvePaths(home) {
    const resolvedHome = resolve(home)
    const root = resolveEnvRoot(resolvedHome, 'CODEX_HOME', '.codex')
    return {
      root,
      skills: join(resolvedHome, '.agents/skills'),
      usesSharedSkills: true,
      instructions: [join(root, 'AGENTS.override.md'), join(root, 'AGENTS.md')],
      mcp: {
        path: join(root, 'config.toml'),
        key: 'mcp_servers',
        format: 'toml',
        variant: 'codex',
      },
      pluginDir: root,
    }
  },
  build: {
    pluginSpec: {
      installDir: '~/.codex/plugins',
      manifestPath: 'plugin.json',
      manifestSchema:
        'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      mcpPath: 'mcp.json',
      mcpSchema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpVariant: 'codex',
      rootVariable: '${PLUGIN_ROOT}',
      supportsPluginData: true,
      supportsAgents: true,
      rulesFormat: 'none',
      hooksFormat: 'codex',
      hookToolAliases: {
        shell: 'Bash',
        file: 'apply_patch|Write|Edit|MultiEdit',
        read: 'Read',
        mcp: 'mcp__.*',
        // Hosted web searches do not emit local tool events.
      },
      portableMcpTypes: true,
    },
    buildMarketplace(ctx): Record<string, string> {
      if (!ctx.sources.length) return {}
      const prefix = ctx.sourcePrefix ?? ''
      const market = {
        name: ctx.marketName,
        interface: { displayName: ctx.displayName },
        plugins: ctx.sources.map((source) => {
          const category = ctx.category ?? source.meta.category
          return {
            name: source.meta.name,
            source: {
              source: 'local',
              path: `./${prefix}codex/${source.meta.name}`,
            },
            policy: {
              installation: 'AVAILABLE',
              authentication: 'ON_INSTALL',
            },
            ...(category && { category }),
          }
        }),
      }
      return {
        '.agents/plugins/marketplace.json': `${JSON.stringify(market, null, 2)}\n`,
      }
    },
  },
  installer: {
    support: 'full',
    buildInstallPlan(ctx) {
      const steps: BuildInstallStep[] = [{ type: 'native-cli', cli: 'codex' }]
      const rulesStep = ctx.buildRulesFallbackStep()
      if (rulesStep) steps.push(rulesStep)
      return {
        method: 'native-cli',
        root: '~/.codex',
        detectCommands: ['codex'],
        detectPaths: ['~/.codex'],
        supported: true,
        steps,
      }
    },
    async uninstall(ctx) {
      const targetRoot = resolveEnvRoot(ctx.home, 'CODEX_HOME', '.codex')
      return uninstallNativeCliPlugin({
        cli: 'codex',
        targetName: 'Codex',
        targetRoot,
        instructionFiles: [
          join(targetRoot, 'AGENTS.override.md'),
          join(targetRoot, 'AGENTS.md'),
        ],
        home: ctx.home,
        pluginName: ctx.pluginName,
        dryRun: ctx.dryRun,
        mode: ctx.mode,
      })
    },
  },
  manage: {
    nativePluginKind: 'codex',
  },
})

export default codexAdapter
