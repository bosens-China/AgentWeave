import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BUILD_MANIFEST_FILE,
  buildPluginProject,
  extractManagedBlock,
  removeManagedBlock,
  upsertManagedBlock,
} from '../index.js'
import { makeTempDir } from './core-fixture.js'

describe('@agentweave/core', () => {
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
      await readFile(join(dir, '.cursor-plugin/marketplace.json'), 'utf8'),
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
})
