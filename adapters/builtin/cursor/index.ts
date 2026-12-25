import {
  ADAPTER_API_VERSION,
  definePlatformAdapter,
} from '@agentweave/protocol'
import {
  assertSafePluginName,
  removePluginDirectoryAt,
  resolveEnvRoot,
} from '@agentweave/protocol/node'
import { join, resolve } from 'node:path'

export const CURSOR_ALLOWED_MANIFEST_FIELDS = [
  '$schema',
  'name',
  'displayName',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'logo',
  'skills',
  'rules',
  'agents',
  'commands',
  'hooks',
  'mcpServers',
]

export const cursorAdapter = definePlatformAdapter({
  apiVersion: ADAPTER_API_VERSION,
  id: 'cursor',
  name: 'Cursor',
  defaultBuildTarget: true,
  detect: {
    commands: ['cursor', 'cursor-agent'],
    paths: ['~/.cursor'],
  },
  paths: {
    root: '~/.cursor',
    skills: '~/.agents/skills',
    usesSharedSkills: true,
    privateSkills: '~/.cursor/skills',
    instructions: '~/.cursor/rules/agentweave.mdc',
    mcp: {
      path: '~/.cursor/mcp.json',
      key: 'mcpServers',
      format: 'jsonc',
      variant: 'cursor',
    },
    pluginDir: '~/.cursor/plugins/local',
  },
  resolvePaths(home) {
    const resolvedHome = resolve(home)
    const root = join(resolvedHome, '.cursor')
    const codexRoot = resolveEnvRoot(resolvedHome, 'CODEX_HOME', '.codex')
    const claudeRoot = resolveEnvRoot(
      resolvedHome,
      'CLAUDE_CONFIG_DIR',
      '.claude',
    )
    return {
      root,
      skills: join(resolvedHome, '.agents/skills'),
      usesSharedSkills: true,
      privateSkills: join(root, 'skills'),
      sharedSkills: [join(claudeRoot, 'skills'), join(codexRoot, 'skills')],
      instructions: join(root, 'rules/agentweave.mdc'),
      mcp: {
        path: join(root, 'mcp.json'),
        key: 'mcpServers',
        format: 'jsonc',
        variant: 'cursor',
      },
      pluginDir: join(root, 'plugins/local'),
    }
  },
  build: {
    pluginSpec: {
      installDir: '~/.cursor/plugins/local',
      manifestPath: '.cursor-plugin/plugin.json',
      mcpPath: 'mcp.json',
      mcpVariant: 'cursor',
      rootVariable: '${CURSOR_PLUGIN_ROOT}',
      supportsPluginData: false,
      supportsAgents: true,
      rulesFormat: 'cursor-mdc',
      hooksFormat: 'cursor',
      hookToolAliases: {
        shell: 'Shell|Bash',
        file: 'Write|Edit|StrReplace|Delete',
        read: 'Read',
        mcp: 'MCP:.*|mcp__.*',
      },
      allowedManifestFields: CURSOR_ALLOWED_MANIFEST_FIELDS,
    },
    buildMarketplace(ctx): Record<string, string> {
      if (!ctx.sources.length) return {}
      const prefix = ctx.sourcePrefix ?? ''
      const market = {
        name: ctx.marketName,
        owner: { name: ctx.owner.name },
        metadata: {
          description: ctx.description,
          ...(ctx.version && { version: ctx.version }),
        },
        plugins: ctx.sources.map((source) => ({
          name: source.meta.name,
          source: `${prefix}cursor/${source.meta.name}`,
          description: source.meta.description ?? source.meta.name,
          ...(source.meta.version && { version: source.meta.version }),
        })),
      }
      return {
        '.cursor-plugin/marketplace.json': `${JSON.stringify(market, null, 2)}\n`,
      }
    },
  },
  installer: {
    support: 'full',
    buildInstallPlan() {
      return {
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
      }
    },
    async uninstall(ctx) {
      const safeName = assertSafePluginName(ctx.pluginName)
      const pluginDir = join(
        resolve(ctx.home),
        '.cursor/plugins/local',
        safeName,
      )
      return removePluginDirectoryAt(pluginDir, safeName, ctx.dryRun)
    },
  },
  manage: {
    nativePluginKind: 'cursor',
  },
})

export default cursorAdapter
