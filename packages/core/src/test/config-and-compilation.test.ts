import { describe, expect, it } from 'vitest'
import {
  BUILTIN_COMPILE_SPECS,
  compilePlugin,
  decodeBase64,
  defineConfig,
  encodeBase64,
  encodeJson,
  extractPluginSource,
  readPluginSource,
  resolveSourceConfig,
  serializePluginSource,
  type CoreTree,
} from '../index.js'
import { buildSampleSourceTree } from './core-fixture.js'

describe('@agentweave/core', () => {
  it('resolves default and custom defineConfig options including copy, marketplace, and adapters', () => {
    const defaults = resolveSourceConfig()
    expect(defaults.outDir).toBe('.')
    expect(defaults.targets).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
    ])
    expect(defaults.marketplace.enabled).toBe(true)
    expect(defaults.explicitMarketplace).toBe(false)
    expect(defaults.copy).toEqual([])

    const distDefaults = resolveSourceConfig({ outDir: 'dist' })
    expect(distDefaults.outDir).toBe('dist')
    expect(distDefaults.marketplace.enabled).toBe(false)
    expect(distDefaults.explicitMarketplace).toBe(false)

    const rootDisabled = resolveSourceConfig({ marketplace: false })
    expect(rootDisabled.outDir).toBe('.')
    expect(rootDisabled.marketplace.enabled).toBe(false)
    expect(rootDisabled.explicitMarketplace).toBe(true)

    const cfg = defineConfig({
      outDir: 'build/plugins',
      marketplace: {
        name: 'yliu-marketplace',
        displayName: 'Yliu Plugins',
        category: 'Productivity',
      },
      copy: [
        'LICENSE',
        {
          from: 'assets/banner.png',
          to: 'docs/banner.png',
          targets: ['codex'],
        },
      ],
      adapters: [
        {
          id: 'pi',
          name: 'Pi',
          pluginSpec: {
            installDir: '~/.pi/packages',
            manifestPath: 'package.json',
          },
        },
      ],
    })
    const resolved = resolveSourceConfig(cfg)
    expect(resolved.outDir).toBe('build/plugins')
    // Built-in 4 targets + registered custom adapter automatically included
    expect(resolved.targets).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
      'pi',
    ])
    expect(resolved.marketplace).toEqual({
      enabled: true,
      name: 'yliu-marketplace',
      displayName: 'Yliu Plugins',
      category: 'Productivity',
    })
    expect(resolved.copy).toEqual([
      { from: 'LICENSE', to: 'LICENSE' },
      { from: 'assets/banner.png', to: 'docs/banner.png', targets: ['codex'] },
    ])
  })

  it('compiles all 7 plugin capabilities and maps metadata cleanly across all 4 built-in targets', () => {
    const source = readPluginSource(buildSampleSourceTree())

    // Codex
    const codex = compilePlugin(source, BUILTIN_COMPILE_SPECS.codex)
    const codexManifest = JSON.parse(
      decodeBase64(codex.tree.files['plugin.json']),
    )
    expect(codexManifest.$schema).toBe(
      'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
    )
    expect(codexManifest.name).toBe('team-kit')
    expect(codexManifest.license).toBe('MIT')
    expect(codexManifest.interface).toBeUndefined()
    expect(codexManifest.suggestedPrompts).toBeUndefined()
    expect(codexManifest.category).toBeUndefined()
    expect(codexManifest.displayName).toBeUndefined()
    expect(codexManifest.extensions['com.openai'].interface).toMatchObject({
      displayName: 'Team Kit',
      shortDescription: 'Cross-platform engineering kit',
      developerName: 'yliu',
      category: 'Productivity',
      defaultPrompt: ['Review this PR'],
    })
    expect(codexManifest.extensions['com.openai'].hooks).toBe(
      './hooks/hooks.json',
    )
    expect(codex.tree.modes?.['skills/deploy/scripts/deploy.sh']).toBe(0o755)
    expect(codex.tree.files['agents/reviewer.md']).toBeUndefined()
    expect(codex.tree.files['codex-agents/reviewer.toml']).toBeDefined()
    expect(codex.tree.files['hooks/hooks.json']).toBeDefined()
    expect(codex.tree.files['.app.json']).toBeDefined()
    expect(codex.tree.files['rules/AGENTS.md']).toBeUndefined()
    expect(codex.warnings.some((w) => w.includes('不含 rules'))).toBe(false)
    const codexMcp = JSON.parse(decodeBase64(codex.tree.files['mcp.json']))
    expect(codexMcp.$schema).toBe(
      'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json',
    )
    expect(codexMcp.mcpServers.docs.type).toBe('streamable-http')
    expect(codexMcp.mcpServers.localTool.type).toBe('stdio')
    expect(codexMcp.mcpServers.localTool.args[0]).toBe(
      '${PLUGIN_ROOT}/scripts/server.mjs',
    )

    // Claude
    const claude = compilePlugin(source, BUILTIN_COMPILE_SPECS.claude)
    const claudeManifest = JSON.parse(
      decodeBase64(claude.tree.files['.claude-plugin/plugin.json']),
    )
    expect(claudeManifest.displayName).toBe('Team Kit')
    expect(claudeManifest.license).toBe('MIT')
    expect(claude.tree.files['agents/reviewer.md']).toBeDefined()
    expect(claude.tree.files['hooks/hooks.json']).toBeDefined()
    expect(claude.tree.files['.app.json']).toBeUndefined()
    const claudeMcp = JSON.parse(decodeBase64(claude.tree.files['.mcp.json']))
    expect(claudeMcp.mcpServers.localTool.args[0]).toBe(
      '${CLAUDE_PLUGIN_ROOT}/scripts/server.mjs',
    )

    // Cursor
    const cursor = compilePlugin(source, BUILTIN_COMPILE_SPECS.cursor)
    const cursorManifest = JSON.parse(
      decodeBase64(cursor.tree.files['.cursor-plugin/plugin.json']),
    )
    expect(cursorManifest.skills).toBe('./skills/')
    expect(cursor.tree.files['agents/reviewer.md']).toBeDefined()
    const cursorAlwaysRule = decodeBase64(cursor.tree.files['rules/style.mdc'])
    expect(cursorAlwaysRule).toContain('alwaysApply: true')
    expect(cursorAlwaysRule).toContain('Always write strict TypeScript.')
    const cursorGlobRule = decodeBase64(cursor.tree.files['rules/ts-only.mdc'])
    expect(cursorGlobRule).toContain('globs: "**/*.ts"')

    // Antigravity
    const agy = compilePlugin(source, BUILTIN_COMPILE_SPECS.antigravity)
    const agyManifest = JSON.parse(decodeBase64(agy.tree.files['plugin.json']))
    expect(agyManifest.name).toBe('team-kit')
    expect(agyManifest.displayName).toBe('Team Kit')
    expect(agyManifest.suggestedPrompts).toEqual(['Review this PR'])
    expect(agyManifest.unknownCustomField).toBeUndefined()
    expect(agyManifest.$schema).toBe(
      'https://antigravity.google/schemas/v1/plugin.json',
    )
    expect(agy.tree.files['agents/reviewer.md']).toBeDefined()
    const agyRules = decodeBase64(agy.tree.files['rules/AGENTS.md'])
    expect(agyRules).toBe('Always write strict TypeScript.\n')
    expect(agyRules).not.toContain('---')
    const agyMcp = JSON.parse(decodeBase64(agy.tree.files['mcp_config.json']))
    expect(agyMcp.mcpServers.docs.serverUrl).toBe(
      'https://mcp.example.com/docs',
    )
    expect(agyMcp.mcpServers.docs.url).toBeUndefined()
    expect(agy.tree.files['hooks.json']).toBeDefined()
    expect(agy.tree.files['assets/logo.svg']).toBeDefined()
  })

  it('extracts native plugins back into canonical source while preserving platform hooks and overrides', () => {
    const claudeNative: CoreTree = {
      files: {
        '.claude-plugin/plugin.json': encodeJson({
          name: 'ops-kit',
          version: '2.0.0',
          description: 'Ops tools',
        }),
        'skills/audit/SKILL.md': encodeBase64(
          '---\nname: audit\ndescription: Audit\n---\n\nCheck logs.\n',
        ),
        '.mcp.json': encodeJson({
          mcpServers: {
            runner: {
              command: 'node',
              args: ['${CLAUDE_PLUGIN_ROOT}/bin/run.js'],
            },
          },
        }),
        'agents/helper.md': encodeBase64('# Helper\n'),
        'hooks/hooks.json': encodeJson({ hooks: { Stop: [] } }),
        'commands/deploy.md': encodeBase64('# Deploy command\n'),
      },
    }

    const extracted = extractPluginSource(claudeNative, 'claude')
    expect(extracted.meta.name).toBe('ops-kit')
    expect(extracted.skills.map((s) => s.id)).toEqual(['audit'])
    expect(extracted.agents.map((a) => a.id)).toEqual(['helper'])
    expect((extracted.mcps[0].config.args as string[])[0]).toBe(
      '${PLUGIN_ROOT}/bin/run.js',
    )
    expect(extracted.platforms.claude?.files['hooks/hooks.json']).toBeDefined()
    expect(
      extracted.platforms.claude?.files['commands/deploy.md'],
    ).toBeDefined()

    const serialized = serializePluginSource(extracted)
    expect(serialized.files['.claude/hooks/hooks.json']).toBeDefined()
    expect(serialized.files['.claude/commands/deploy.md']).toBeDefined()
    expect(serialized.files['skills/audit/SKILL.md']).toBeDefined()
    expect(serialized.files['agents/helper.md']).toBeDefined()

    const cursorNative: CoreTree = {
      files: {
        '.cursor-plugin/plugin.json': encodeJson({ name: 'cursor-kit' }),
        'rules/global.mdc': encodeBase64(
          '---\ndescription: Global\nalwaysApply: true\n---\n\nUse strict mode.\n',
        ),
        'rules/scoped.mdc': encodeBase64(
          '---\ndescription: Scoped\nglobs: "*.py"\nalwaysApply: false\n---\n\nUse type hints.\n',
        ),
      },
    }
    const cursorExtracted = extractPluginSource(cursorNative, 'cursor')
    expect(cursorExtracted.rules.map((r) => r.id)).toEqual(['global', 'scoped'])
    expect(cursorExtracted.rules[1].content).toContain('---')
    expect(cursorExtracted.rules[1].content).toContain('description: "Scoped"')
    expect(cursorExtracted.rules[1].content).toContain('globs: "*.py"')
    expect(cursorExtracted.rules[1].content).toContain('alwaysApply: false')
    expect(
      cursorExtracted.platforms.cursor?.files['rules/scoped.mdc'],
    ).toBeUndefined()
  })
})
