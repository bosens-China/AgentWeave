import {
  ADAPTER_API_VERSION,
  definePlatformAdapter,
} from '@agentweave/protocol'
import {
  assertSafePluginName,
  removePluginDirectoryAt,
  resolveAntigravityRoot,
} from '@agentweave/protocol/node'
import { join, resolve } from 'node:path'

export const ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS = [
  '$schema',
  'name',
  'description',
  'logo',
  'suggestedPrompts',
  'displayName',
  'version',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'skills',
  'extensions',
  'disabled',
]

export const antigravityAdapter = definePlatformAdapter({
  apiVersion: ADAPTER_API_VERSION,
  id: 'antigravity',
  name: 'Antigravity',
  defaultBuildTarget: true,
  detect: {
    commands: ['antigravity', 'agy'],
    paths: ['{{antigravityRoot}}'],
  },
  paths: {
    root: '{{antigravityRoot}}',
    instructions: '~/.gemini/GEMINI.md',
    mcp: {
      path: '{{antigravityRoot}}/mcp_config.json',
      key: 'mcpServers',
      format: 'jsonc',
      variant: 'antigravity',
    },
    pluginDir: '{{antigravityRoot}}/plugins',
  },
  async resolvePaths(home) {
    const resolvedHome = resolve(home)
    const root = await resolveAntigravityRoot(resolvedHome)
    return {
      root,
      skills: join(root, 'skills'),
      instructions: join(resolvedHome, '.gemini/GEMINI.md'),
      mcp: {
        path: join(root, 'mcp_config.json'),
        key: 'mcpServers',
        format: 'jsonc',
        variant: 'antigravity',
      },
      pluginDir: join(root, 'plugins'),
    }
  },
  build: {
    pluginSpec: {
      installDir: '{{antigravityRoot}}/plugins',
      manifestPath: 'plugin.json',
      manifestSchema: 'https://antigravity.google/schemas/v1/plugin.json',
      mcpPath: 'mcp_config.json',
      mcpVariant: 'antigravity',
      rootVariable: '${PLUGIN_ROOT}',
      supportsPluginData: true,
      supportsAgents: true,
      rulesFormat: 'antigravity',
      hooksFormat: 'antigravity',
      hookToolAliases: {
        shell: 'run_command',
        file: 'write_to_file|replace_file_content|multi_replace_file_content|edit_file|write_file',
        read: 'view_file|read_file',
        mcp: 'call_mcp_tool|mcp_.*',
        web: 'search_web|read_url_content',
      },
      allowedManifestFields: ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS,
    },
  },
  installer: {
    support: 'full',
    buildInstallPlan() {
      return {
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
      }
    },
    async uninstall(ctx) {
      const safeName = assertSafePluginName(ctx.pluginName)
      const root = await resolveAntigravityRoot(ctx.home)
      const pluginDir = join(root, 'plugins', safeName)
      return removePluginDirectoryAt(pluginDir, safeName, ctx.dryRun)
    },
  },
  manage: {
    nativePluginKind: 'antigravity',
  },
})

export default antigravityAdapter
