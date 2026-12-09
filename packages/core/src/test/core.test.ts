import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BUILD_MANIFEST_FILE,
  BUILTIN_COMPILE_SPECS,
  buildPluginProject,
  compilePlugin,
  decodeBase64,
  defineAdapter,
  defineConfig,
  encodeBase64,
  encodeJson,
  extractManagedBlock,
  extractPluginSource,
  readPluginSource,
  removeManagedBlock,
  resolveSourceConfig,
  serializePluginSource,
  upsertManagedBlock,
  type CoreTree,
} from '../index.js'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'agentweave-core-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

function buildSampleSourceTree(): CoreTree {
  return {
    files: {
      'plugin.json': encodeJson({
        name: 'team-kit',
        version: '1.2.0',
        description: 'Cross-platform engineering kit',
        displayName: 'Team Kit',
        category: 'Productivity',
        license: 'MIT',
        keywords: ['workflow', 'engineering'],
        author: { name: 'yliu' },
        homepage: 'https://example.com/team-kit',
        logo: './assets/logo.svg',
        suggestedPrompts: ['Review this PR'],
        unknownCustomField: 'should-be-filtered-on-antigravity',
      }),
      'skills/deploy/SKILL.md': encodeBase64(
        '---\nname: deploy\ndescription: Deploy safely\n---\n\nRun ./scripts/deploy.sh\n',
      ),
      'skills/deploy/scripts/deploy.sh': encodeBase64('#!/bin/sh\necho ok\n'),
      'mcp.json': encodeJson({
        mcpServers: {
          docs: {
            url: 'https://mcp.example.com/docs',
          },
          localTool: {
            command: 'node',
            args: ['${PLUGIN_ROOT}/scripts/server.mjs'],
          },
        },
      }),
      'agents/reviewer.md': encodeBase64(
        '---\nname: reviewer\ndescription: Reviews code\n---\n\nBe thorough.\n',
      ),
      'rules/style.md': encodeBase64(
        '---\ndescription: Code style\n---\n\nAlways write strict TypeScript.\n',
      ),
      '.claude/hooks/hooks.json': encodeJson({
        hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [] }] },
      }),
      '.codex/hooks/hooks.json': encodeJson({
        hooks: { SessionStart: [] },
      }),
      '.codex/.app.json': encodeJson({ app: 'codex-only' }),
      '.cursor/rules/ts-only.mdc': encodeBase64(
        '---\ndescription: TS files\nglobs: "**/*.ts"\nalwaysApply: false\n---\n\nPrefer const.\n',
      ),
      '.antigravity/hooks.json': encodeJson({ hooks: [] }),
      '.antigravity/assets/logo.svg': encodeBase64('<svg/>'),
    },
    modes: {
      'skills/deploy/scripts/deploy.sh': 0o755,
    },
  }
}

describe('@agentweave/core', () => {
  it('resolves default and custom defineConfig options including copy, marketplace, and adapters', () => {
    const defaults = resolveSourceConfig()
    expect(defaults.outDir).toBe('dist')
    expect(defaults.targets).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
    ])
    expect(defaults.marketplace.enabled).toBe(false)
    expect(defaults.copy).toEqual([])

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
    expect(codexManifest.$schema).toContain('agent-plugins.org')
    expect(codexManifest.name).toBe('team-kit')
    expect(codexManifest.license).toBe('MIT')
    expect(codexManifest.interface).toMatchObject({
      displayName: 'Team Kit',
      shortDescription: 'Cross-platform engineering kit',
      developerName: 'yliu',
      category: 'Productivity',
      defaultPrompt: ['Review this PR'],
    })
    expect(codex.tree.modes?.['skills/deploy/scripts/deploy.sh']).toBe(0o755)
    expect(codex.tree.files['agents/reviewer.md']).toBeDefined()
    expect(codex.tree.files['hooks/hooks.json']).toBeDefined()
    expect(codex.tree.files['.app.json']).toBeDefined()
    expect(codex.tree.files['rules/AGENTS.md']).toBeUndefined()
    expect(codex.warnings.some((w) => w.includes('常驻规则'))).toBe(true)
    const codexMcp = JSON.parse(decodeBase64(codex.tree.files['mcp.json']))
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
    expect(agyManifest.$schema).toBeUndefined()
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
    expect(cursorExtracted.rules.map((r) => r.id)).toEqual(['global'])
    expect(
      cursorExtracted.platforms.cursor?.files['rules/scoped.mdc'],
    ).toBeDefined()
  })

  it('loads agentweave.config.ts with fixed agentweave/ source dir, adapters, copy rules, and Codex/Claude/Cursor marketplaces', async () => {
    const dir = await makeTempDir()
    await mkdir(join(dir, 'agentweave/skills/hello'), { recursive: true })
    await mkdir(join(dir, 'agentweave/rules'), { recursive: true })
    await mkdir(join(dir, 'shared-docs'), { recursive: true })
    await mkdir(join(dir, 'agentweave/.codex/skills/hello/agents'), {
      recursive: true,
    })

    await writeFile(join(dir, 'LICENSE'), 'MIT License\n')
    await writeFile(join(dir, 'shared-docs/guide.md'), '# Guide\n')
    await writeFile(
      join(dir, 'agentweave/.codex/skills/hello/agents/openai.yaml'),
      'interface:\n  display_name: Hello\n',
    )
    await writeFile(
      join(dir, 'agentweave/skills/hello/SKILL.md'),
      '---\nname: hello\ndescription: Say hi\n---\n\nHi!\n',
    )
    await writeFile(
      join(dir, 'agentweave/rules/base.md'),
      'Always test before merge.\n',
    )

    // Real TypeScript config file (just like vite.config.ts!)
    await writeFile(
      join(dir, 'agentweave.config.ts'),
      `
export default {
  outDir: 'dist',
  plugin: {
    name: 'yliu-skills',
    version: '0.3.0',
    displayName: 'Yliu Skills',
    description: 'Reusable workflows',
    author: { name: 'Yliu', url: 'https://github.com/bosens-China' },
    license: 'MIT',
    category: 'Productivity',
    suggestedPrompts: ['Review PR'],
  },
  marketplace: {
    name: 'yliu-marketplace',
    displayName: 'Yliu Plugins',
    description: 'Yliu reusable agent skills',
    category: 'Productivity',
  },
  copy: [
    'LICENSE',
    { from: 'shared-docs', to: 'docs', targets: ['codex', 'pi'] },
  ],
  adapters: [
    {
      id: 'pi',
      name: 'Pi',
      compile(source: { meta: { name: string; version?: string }; skills: Array<{ id: string; files: Record<string, string> }> }) {
        const files: Record<string, string> = {
          'package.json': Buffer.from(
            JSON.stringify({
              name: source.meta.name,
              version: source.meta.version ?? '1.0.0',
              pi: { skills: ['./skills'] },
            }, null, 2) + '\\n',
          ).toString('base64'),
        }
        for (const skill of source.skills) {
          for (const [rel, data] of Object.entries(skill.files)) {
            files['skills/' + skill.id + '/' + rel] = data
          }
        }
        return { tree: { files }, warnings: [] }
      },
    },
  ],
}
`,
    )

    const first = await buildPluginProject({ from: dir })
    expect(first.pluginName).toBe('yliu-skills')
    expect(first.sourceDir).toBe('agentweave')
    expect(first.targets.map((t) => t.targetId)).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
      'pi',
    ])

    const buildManifest = JSON.parse(
      await readFile(join(dir, 'dist', BUILD_MANIFEST_FILE), 'utf8'),
    )
    expect(buildManifest.pluginName).toBe('yliu-skills')

    // All 3 marketplaces generated cleanly inside dist/
    const codexMarket = JSON.parse(
      await readFile(
        join(dir, 'dist/.agents/plugins/marketplace.json'),
        'utf8',
      ),
    )
    expect(codexMarket.name).toBe('yliu-marketplace')
    expect(codexMarket.plugins[0].source.path).toBe('./codex/yliu-skills')
    expect(codexMarket.plugins[0].category).toBe('Productivity')

    const claudeMarket = JSON.parse(
      await readFile(join(dir, 'dist/.claude-plugin/marketplace.json'), 'utf8'),
    )
    expect(claudeMarket.name).toBe('yliu-marketplace')
    expect(claudeMarket.plugins[0].source).toBe('./claude/yliu-skills')

    const cursorMarket = JSON.parse(
      await readFile(join(dir, 'dist/.cursor-plugin/marketplace.json'), 'utf8'),
    )
    expect(cursorMarket.name).toBe('yliu-marketplace')
    expect(cursorMarket.plugins[0].source).toBe('cursor/yliu-skills')

    // Copy rules verified: LICENSE on all targets, docs/guide.md only on codex & pi
    expect(
      await readFile(join(dir, 'dist/claude/yliu-skills/LICENSE'), 'utf8'),
    ).toBe('MIT License\n')
    expect(
      await readFile(join(dir, 'dist/codex/yliu-skills/docs/guide.md'), 'utf8'),
    ).toBe('# Guide\n')
    expect(
      await readFile(join(dir, 'dist/pi/yliu-skills/docs/guide.md'), 'utf8'),
    ).toBe('# Guide\n')
    await expect(
      stat(join(dir, 'dist/claude/yliu-skills/docs/guide.md')),
    ).rejects.toThrow()

    // Platform-private .codex/skills/hello/agents/openai.yaml stays strictly in codex
    expect(
      await readFile(
        join(dir, 'dist/codex/yliu-skills/skills/hello/agents/openai.yaml'),
        'utf8',
      ),
    ).toContain('display_name: Hello')
    await expect(
      stat(
        join(dir, 'dist/cursor/yliu-skills/skills/hello/agents/openai.yaml'),
      ),
    ).rejects.toThrow()

    // Custom Pi adapter output verified
    const piPkg = JSON.parse(
      await readFile(join(dir, 'dist/pi/yliu-skills/package.json'), 'utf8'),
    )
    expect(piPkg.pi.skills).toEqual(['./skills'])

    // Idempotent rebuild
    const second = await buildPluginProject({ from: dir })
    expect(second.targets.map((t) => t.files)).toEqual(
      first.targets.map((t) => t.files),
    )
  })

  it('supports monorepo multi-plugin layout under agentweave/<pluginName>/', async () => {
    const dir = await makeTempDir()
    await mkdir(join(dir, 'agentweave/alpha/skills/one'), { recursive: true })
    await mkdir(join(dir, 'agentweave/beta/skills/two'), { recursive: true })
    await writeFile(
      join(dir, 'agentweave/alpha/plugin.json'),
      JSON.stringify({ name: 'alpha', version: '1.0.0', description: 'Alpha' }),
    )
    await writeFile(
      join(dir, 'agentweave/alpha/skills/one/SKILL.md'),
      '---\nname: one\ndescription: One\n---\n\nOne\n',
    )
    await writeFile(
      join(dir, 'agentweave/beta/plugin.json'),
      JSON.stringify({ name: 'beta', version: '2.0.0', description: 'Beta' }),
    )
    await writeFile(
      join(dir, 'agentweave/beta/skills/two/SKILL.md'),
      '---\nname: two\ndescription: Two\n---\n\nTwo\n',
    )

    const manifest = await buildPluginProject({
      from: dir,
      targets: ['codex', 'cursor'],
      marketplace: true,
    })
    expect(manifest.plugins).toEqual(['alpha', 'beta'])
    expect(manifest.targets.map((t) => t.dir)).toEqual([
      'codex/alpha',
      'cursor/alpha',
      'codex/beta',
      'cursor/beta',
    ])
    const cursorMarket = JSON.parse(
      await readFile(join(dir, 'dist/.cursor-plugin/marketplace.json'), 'utf8'),
    )
    expect(cursorMarket.plugins.map((p: { name: string }) => p.name)).toEqual([
      'alpha',
      'beta',
    ])
  })

  it('supports parameterized blockId in managed instruction blocks independently', () => {
    const step1 = upsertManagedBlock(null, 'AgentWeave global rules')
    const step2 = upsertManagedBlock(step1.text, 'Team rules', 'my-team')
    expect(step2.mode).toBe('append')
    expect(extractManagedBlock(step2.text)).toMatchObject({
      found: true,
      content: 'AgentWeave global rules',
    })
    expect(extractManagedBlock(step2.text, 'my-team')).toMatchObject({
      found: true,
      content: 'Team rules',
    })

    const removed = removeManagedBlock(step2.text, 'my-team')
    expect(removed.found).toBe(true)
    expect(extractManagedBlock(removed.text, 'my-team')).toEqual({
      found: false,
    })
    expect(extractManagedBlock(removed.text)).toMatchObject({
      found: true,
      content: 'AgentWeave global rules',
    })

    expect(() =>
      upsertManagedBlock(null, '<!-- my-team:start -->', 'my-team'),
    ).toThrow('保留标记行')
  })

  it('preserves shared plugin assets, deep-merges manifest overlays, supports defineAdapter privateDir/transformOverlay/buildMarketplace, and preserves monorepo names', async () => {
    const dir = await makeTempDir()
    await mkdir(join(dir, 'agentweave/alpha/skills/one'), { recursive: true })
    await mkdir(join(dir, 'agentweave/alpha/bin'), { recursive: true })
    await mkdir(join(dir, 'agentweave/alpha/.acme-private'), {
      recursive: true,
    })
    await mkdir(join(dir, 'agentweave/beta/skills/two'), { recursive: true })

    await writeFile(
      join(dir, 'agentweave/alpha/plugin.json'),
      JSON.stringify({ name: 'alpha', version: '1.0.0', description: 'Alpha' }),
    )
    await writeFile(
      join(dir, 'agentweave/alpha/skills/one/SKILL.md'),
      '---\nname: one\ndescription: One\n---\n\nOne\n',
    )
    await writeFile(
      join(dir, 'agentweave/alpha/bin/server.mjs'),
      'console.log("ok")\n',
    )
    await writeFile(
      join(dir, 'agentweave/alpha/.acme-private/acme.json'),
      JSON.stringify({ extraTag: 'from-private-dir' }),
    )
    await writeFile(
      join(dir, 'agentweave/beta/plugin.json'),
      JSON.stringify({ name: 'beta', version: '2.0.0', description: 'Beta' }),
    )
    await writeFile(
      join(dir, 'agentweave/beta/skills/two/SKILL.md'),
      '---\nname: two\ndescription: Two\n---\n\nTwo\n',
    )

    const acmeAdapter = defineAdapter({
      id: 'acme',
      name: 'Acme',
      privateDir: '.acme-private',
      pluginSpec: {
        installDir: '~/.acme/plugins',
        manifestPath: 'acme.json',
        mcpPath: 'acme-mcp.json',
      },
      transformOverlay(overlay) {
        return {
          ...overlay,
          files: {
            ...overlay.files,
            'transformed.txt': encodeBase64('transformed\n'),
          },
        }
      },
      buildMarketplace(ctx) {
        return {
          'acme-marketplace.json': JSON.stringify({
            name: ctx.marketName,
            plugins: ctx.sources.map((s) => s.meta.name),
          }),
        }
      },
    })

    const manifest = await buildPluginProject({
      from: dir,
      config: defineConfig({
        targets: ['codex', 'acme'],
        plugin: { name: 'should-not-overwrite-monorepo', license: 'MIT' },
        marketplace: { name: 'team-market' },
        adapters: [acmeAdapter],
      }),
    })

    expect(manifest.plugins).toEqual(['alpha', 'beta'])
    // Shared non-dot asset preserved on all targets
    expect(
      await readFile(join(dir, 'dist/codex/alpha/bin/server.mjs'), 'utf8'),
    ).toBe('console.log("ok")\n')
    expect(
      await readFile(join(dir, 'dist/acme/alpha/bin/server.mjs'), 'utf8'),
    ).toBe('console.log("ok")\n')
    // Manifest deep-merged (keeps generated name/version/license AND adds extraTag)
    const acmeAlphaManifest = JSON.parse(
      await readFile(join(dir, 'dist/acme/alpha/acme.json'), 'utf8'),
    )
    expect(acmeAlphaManifest).toMatchObject({
      name: 'alpha',
      version: '1.0.0',
      license: 'MIT',
      extraTag: 'from-private-dir',
    })
    // transformOverlay ran
    expect(
      await readFile(join(dir, 'dist/acme/alpha/transformed.txt'), 'utf8'),
    ).toBe('transformed\n')
    // Custom buildMarketplace emitted file
    const acmeMarket = JSON.parse(
      await readFile(join(dir, 'dist/acme-marketplace.json'), 'utf8'),
    )
    expect(acmeMarket).toEqual({
      name: 'team-market',
      plugins: ['alpha', 'beta'],
    })
  })
})
