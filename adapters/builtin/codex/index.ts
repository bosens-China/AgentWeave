import {
  ADAPTER_API_VERSION,
  definePlatformAdapter,
  type BuildInstallStep,
} from '@agentweave/protocol'
import {
  codexAgentManagedHeader,
  removeManagedCodexAgents,
  resolveEnvRoot,
  uninstallNativeCliPlugin,
} from '@agentweave/protocol/node'
import { join, resolve } from 'node:path'

export const CODEX_ALLOWED_MANIFEST_FIELDS = [
  '$schema',
  'name',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'extensions',
]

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
    privateSkills: '~/.codex/skills',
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
      privateSkills: join(root, 'skills'),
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
      agentFormat: 'codex-toml',
      rulesFormat: 'none',
      hooksFormat: 'codex',
      hookToolAliases: {
        shell: 'Bash',
        file: 'apply_patch|Write|Edit|MultiEdit',
        read: 'Read',
        mcp: 'mcp__.*',
        // Hosted web searches do not emit local tool events.
      },
      allowedManifestFields: CODEX_ALLOWED_MANIFEST_FIELDS,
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
      if (ctx.source.agents.length) {
        steps.push({
          type: 'copy-files',
          from: 'codex-agents',
          to: '{{codexRoot}}/agents',
          managedMarker: codexAgentManagedHeader(ctx.pluginName),
        })
      }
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
      const base = await uninstallNativeCliPlugin({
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
      const agentsResult = await removeManagedCodexAgents(
        join(targetRoot, 'agents'),
        ctx.pluginName,
        ctx.dryRun,
      )
      return {
        found: base.found || agentsResult.found,
        paths: [...base.paths, ...agentsResult.paths],
        warnings: [...base.warnings, ...agentsResult.warnings],
        removedItems: [...base.removedItems, ...agentsResult.removedItems],
      }
    },
  },
  manage: {
    nativePluginKind: 'codex',
  },
})

export default codexAdapter
