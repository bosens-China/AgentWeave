import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BUILTIN_COMPILE_SPECS,
  OFFICIAL_ADAPTERS,
  buildPluginProject,
  compilePlugin,
  decodeBase64,
  encodeBase64,
  encodeJson,
  extractPluginSource,
  formatRulesForInstructionBlock,
  packBuildArtifacts,
  readPluginSource,
  serializePluginSource,
  type CoreTree,
} from '../index.js'

const temps: string[] = []

afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

describe('convention directory contract, Cursor comment directives, rules fallback, and adapter registry', () => {
  it('registers all 5 official platform adapters uniformly without external installs', () => {
    expect(OFFICIAL_ADAPTERS.map((a) => a.id)).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
      'pi',
    ])
    for (const adapter of OFFICIAL_ADAPTERS) {
      expect(typeof adapter.uninstall).toBe('function')
    }
  })

  it('warns on non-compliant files in rules/, agents/, skills/ and never leaks them into assets or outputs', () => {
    const tree: CoreTree = {
      files: {
        'plugin.json': encodeJson({ name: 'strict-kit', version: '1.0.0' }),
        'skills/review/SKILL.md': encodeBase64(
          '---\nname: review\ndescription: Review\n---\nCheck PRs.\n',
        ),
        'skills/README.txt': encodeBase64('stray file in skills'),
        'skills/orphan/note.md': encodeBase64('missing SKILL.md'),
        'agents/helper.md': encodeBase64('# Helper\n'),
        'agents/sub/nested.md': encodeBase64('# Nested\n'),
        'agents/notes.txt': encodeBase64('not markdown'),
        'rules/base.md': encodeBase64('Always write tests.\n'),
        'rules/cursor-only.mdc': encodeBase64(
          '---\ndescription: Old mdc\nalwaysApply: true\n---\nBad location.\n',
        ),
        'rules/sub/nested.md': encodeBase64('Nested rule.\n'),
        'rules/notes.txt': encodeBase64('Plain text.\n'),
        'rules/invalid-flag.md': encodeBase64(
          '---\ndescription: Bad flag\nalwaysApply: maybe\n---\nInvalid alwaysApply value.\n',
        ),
        'README.md': encodeBase64('# Strict Kit\n'),
      },
    }

    const source = readPluginSource(tree)
    expect(source.skills.map((s) => s.id)).toEqual(['review'])
    expect(source.agents.map((a) => a.id)).toEqual(['helper'])
    expect(source.rules.map((r) => r.id)).toEqual(['base'])
    expect(Object.keys(source.assets?.files ?? {})).toEqual(['README.md'])
    expect(source.warnings?.length).toBe(8)
    expect(source.warnings?.some((w) => w.includes('skills/README.txt'))).toBe(
      true,
    )
    expect(
      source.warnings?.some((w) => w.includes('agents/sub/nested.md')),
    ).toBe(true)
    expect(
      source.warnings?.some((w) => w.includes('rules/cursor-only.mdc')),
    ).toBe(true)
    expect(
      source.warnings?.some((w) => w.includes('rules/invalid-flag.md')),
    ).toBe(true)

    const codex = compilePlugin(source, BUILTIN_COMPILE_SPECS.codex)
    expect(
      Object.keys(codex.tree.files).filter((p) => p.startsWith('rules/')),
    ).toEqual([])
    expect(codex.tree.files['skills/README.txt']).toBeUndefined()
    expect(codex.tree.files['agents/sub/nested.md']).toBeUndefined()
    expect(codex.tree.files['README.md']).toBeDefined()
  })

  it('compiles <!-- agentweave:cursor --> directives to Cursor .mdc, strips them elsewhere, and round-trips with 0 warnings', () => {
    const sourceTree: CoreTree = {
      files: {
        'plugin.json': encodeJson({ name: 'rt-kit', version: '1.0.0' }),
        'skills/review/SKILL.md': encodeBase64(
          '---\nname: review\ndescription: Review\n---\nCheck code.\n',
        ),
        'rules/alpha.md': encodeBase64(
          [
            '<!-- agentweave:cursor',
            'description: TypeScript 编码规范',
            'globs: "**/*.ts"',
            'alwaysApply: false',
            '-->',
            '',
            '优先使用 TypeScript 类型推导。',
            '',
          ].join('\n'),
        ),
        'rules/beta.md': encodeBase64('保持函数短小。\n'),
      },
    }

    const source = readPluginSource(sourceTree)
    expect(source.warnings).toBeUndefined()

    // Cursor compiles directive into frontmatter and strips comment from body
    const cursor = compilePlugin(source, BUILTIN_COMPILE_SPECS.cursor)
    const alphaMdc = decodeBase64(cursor.tree.files['rules/alpha.mdc'])
    expect(alphaMdc).toContain('description: "TypeScript 编码规范"')
    expect(alphaMdc).toContain('globs: "**/*.ts"')
    expect(alphaMdc).toContain('alwaysApply: false')
    expect(alphaMdc).toContain('优先使用 TypeScript 类型推导。')
    expect(alphaMdc).not.toContain('<!-- agentweave:cursor')

    const betaMdc = decodeBase64(cursor.tree.files['rules/beta.mdc'])
    expect(betaMdc).toContain('alwaysApply: true')
    expect(betaMdc).toContain('保持函数短小。')

    // Antigravity strips cursor directive cleanly
    const agy = compilePlugin(source, BUILTIN_COMPILE_SPECS.antigravity)
    const agyRules = decodeBase64(agy.tree.files['rules/AGENTS.md'])
    expect(agyRules).toContain('优先使用 TypeScript 类型推导。')
    expect(agyRules).toContain('保持函数短小。')
    expect(agyRules).not.toContain('agentweave:cursor')
    expect(agyRules).not.toContain('globs:')

    // Multi-file instruction block format uses `## filename.md`
    const blockBody = formatRulesForInstructionBlock(source.rules)
    expect(blockBody).toBe(
      '## alpha.md\n优先使用 TypeScript 类型推导。\n\n## beta.md\n保持函数短小。',
    )
    // Single-file instruction block omits heading
    expect(formatRulesForInstructionBlock([source.rules[1]])).toBe(
      '保持函数短小。',
    )

    // Bidirectional round-trip: Cursor output -> extract -> serialize -> readPluginSource (0 warnings) -> recompile
    const extractedFromCursor = extractPluginSource(cursor.tree, 'cursor')
    const serialized = serializePluginSource(extractedFromCursor)
    const reparsed = readPluginSource(serialized)
    expect(reparsed.warnings).toBeUndefined()
    expect(reparsed.rules.map((r) => r.id)).toEqual(['alpha', 'beta'])
    const recompiledCursor = compilePlugin(
      reparsed,
      BUILTIN_COMPILE_SPECS.cursor,
    )
    expect(decodeBase64(recompiledCursor.tree.files['rules/alpha.mdc'])).toBe(
      alphaMdc,
    )

    // Bidirectional round-trip: Antigravity output -> extract -> serialize -> readPluginSource (0 warnings)
    const extractedFromAgy = extractPluginSource(agy.tree, 'antigravity')
    const agyReparsed = readPluginSource(
      serializePluginSource(extractedFromAgy),
    )
    expect(agyReparsed.warnings).toBeUndefined()
    expect(agyReparsed.rules.map((r) => r.id)).toEqual(['default'])
    expect(agyReparsed.rules[0].content).toContain(
      '优先使用 TypeScript 类型推导。',
    )
  })

  it('skips unsupported targets without error for rules-only plugins and respects rules: false', async () => {
    const repo = await makeTempDir('aw-pure-rules-')
    await mkdir(join(repo, 'agentweave/rules'), { recursive: true })
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'rules-only', version: '1.0.0' }),
    )
    await writeFile(
      join(repo, 'agentweave/rules/style.md'),
      'Use clean names.\n',
    )

    const manifest = await buildPluginProject({
      from: repo,
      outDir: 'dist',
      targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi'],
      marketplace: true,
    })

    const byTarget = new Map(manifest.targets.map((t) => [t.targetId, t]))
    expect(byTarget.get('cursor')?.files).toBeGreaterThan(0)
    expect(byTarget.get('cursor')?.install?.supported).toBe(true)
    expect(byTarget.get('antigravity')?.files).toBeGreaterThan(0)
    expect(byTarget.get('antigravity')?.install?.supported).toBe(true)

    for (const skippedId of ['codex', 'claude', 'pi']) {
      const summary = byTarget.get(skippedId)
      expect(summary?.files).toBe(0)
      expect(summary?.install?.supported).toBe(false)
      expect(summary?.install?.steps).toEqual([])
      await expect(
        stat(join(repo, 'dist', skippedId, 'rules-only')),
      ).rejects.toThrow()
    }
    // Codex & Claude marketplaces must not be generated when all plugins were skipped for them
    expect(manifest.marketplaceFiles).toEqual([
      '.cursor-plugin/marketplace.json',
    ])

    // Packing a rules-only build skips unsupported empty targets instead of throwing
    const packed = await packBuildArtifacts({
      from: join(repo, 'dist'),
      outFile: join(repo, 'rules-only.tar.gz'),
    })
    expect(packed.files).toBeGreaterThan(1)

    // Now add a skill and disable rules fallback explicitly
    await mkdir(join(repo, 'agentweave/skills/lint'), { recursive: true })
    await writeFile(
      join(repo, 'agentweave/skills/lint/SKILL.md'),
      '---\nname: lint\ndescription: Lint\n---\nRun lint.\n',
    )
    // With default rules fallback enabled, mixed plugins build cleanly without false-positive warnings
    await writeFile(
      join(repo, 'agentweave/mcp.json'),
      JSON.stringify({
        mcpServers: { docs: { url: 'https://docs.example.test/mcp' } },
      }),
    )
    const fallbackManifest = await buildPluginProject({
      from: repo,
      outDir: 'dist-fallback',
      targets: ['codex', 'claude', 'pi'],
    })
    for (const target of fallbackManifest.targets) {
      expect(
        target.install?.steps.some(
          (step) => step.type === 'upsert-instruction-block',
        ),
      ).toBe(true)
      expect(target.warnings).toEqual([])
    }

    // Custom adapter with no native rules and no global instructions path must still warn
    const noInstructionsManifest = await buildPluginProject({
      from: repo,
      outDir: 'dist-custom-no-inst',
      targets: ['bare'],
      extraAdapters: [
        {
          apiVersion: 1,
          id: 'bare',
          name: 'Bare',
          pluginSupport: 'full',
          pluginSpec: {
            manifestPath: 'plugin.json',
            mcpPath: 'mcp.json',
            mcpVariant: 'standard',
            installDir: '~/.bare/plugins',
            rulesFormat: 'none',
          },
        },
      ],
    })
    expect(
      noInstructionsManifest.targets[0].warnings.some((w) =>
        w.includes('未配置全局规则路径'),
      ),
    ).toBe(true)

    const disabledManifest = await buildPluginProject({
      from: repo,
      outDir: 'dist-off',
      targets: ['codex', 'claude', 'pi'],
      config: { rules: false },
    })
    for (const target of disabledManifest.targets) {
      expect(
        target.install?.steps.some(
          (step) => step.type === 'upsert-instruction-block',
        ),
      ).toBe(false)
      expect(target.warnings.some((w) => w.includes('不会包含 rules'))).toBe(
        true,
      )
    }
  })

  it('preserves glob-scoped Cursor rules and quoted descriptions across round-trip', () => {
    const cursorTree: CoreTree = {
      files: {
        '.cursor-plugin/plugin.json': encodeJson({
          name: 'quote-kit',
          version: '1.0.0',
        }),
        'rules/ts.mdc': encodeBase64(
          '---\ndescription: "Use \\"strict\\" mode"\nglobs: "**/*.ts"\n---\n\nAlways enable strict.\n',
        ),
      },
    }
    const extracted = extractPluginSource(
      cursorTree,
      'cursor',
      BUILTIN_COMPILE_SPECS.cursor,
    )
    const recompiled = compilePlugin(extracted, BUILTIN_COMPILE_SPECS.cursor)
    const mdc = decodeBase64(recompiled.tree.files['rules/ts.mdc'])
    expect(mdc).toContain('alwaysApply: false')
    expect(mdc).toContain('globs: "**/*.ts"')
    expect(mdc).toContain('description: "Use \\"strict\\" mode"')
  })
})
