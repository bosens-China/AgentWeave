import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildPluginProject,
  defineAdapter,
  defineConfig,
  encodeBase64,
  runCoreCli,
} from '../index.js'
import { makeTempDir } from './core-fixture.js'

describe('@agentweave/core', () => {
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
      await readFile(join(dir, 'codex/alpha/bin/server.mjs'), 'utf8'),
    ).toBe('console.log("ok")\n')
    expect(await readFile(join(dir, 'acme/alpha/bin/server.mjs'), 'utf8')).toBe(
      'console.log("ok")\n',
    )
    // Manifest deep-merged (keeps generated name/version/license AND adds extraTag)
    const acmeAlphaManifest = JSON.parse(
      await readFile(join(dir, 'acme/alpha/acme.json'), 'utf8'),
    )
    expect(acmeAlphaManifest).toMatchObject({
      name: 'alpha',
      version: '1.0.0',
      license: 'MIT',
      extraTag: 'from-private-dir',
    })
    // transformOverlay ran
    expect(
      await readFile(join(dir, 'acme/alpha/transformed.txt'), 'utf8'),
    ).toBe('transformed\n')
    // Custom buildMarketplace emitted file
    const acmeMarket = JSON.parse(
      await readFile(join(dir, 'acme-marketplace.json'), 'utf8'),
    )
    expect(acmeMarket).toEqual({
      name: 'team-market',
      plugins: ['alpha', 'beta'],
    })
  })

  it('supports DX features: package.json version fallback, --version override, root marketplace, auto openai.yaml filtering, exclude rules, clean manifests, and unified outDir validation', async () => {
    const dir = await makeTempDir()
    await mkdir(join(dir, 'agentweave/skills/commit/agents'), {
      recursive: true,
    })
    await mkdir(join(dir, 'agentweave/skills/commit/scripts'), {
      recursive: true,
    })
    await mkdir(join(dir, '.codegraph'), { recursive: true })
    await mkdir(join(dir, 'unrelated-dist/old'), { recursive: true })

    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'my-skills', version: '0.3.0' }),
    )
    await writeFile(join(dir, 'LICENSE'), 'MIT\n')
    await writeFile(join(dir, '.codegraph/index.db'), 'binary-index')
    await writeFile(
      join(dir, 'unrelated-dist/old/junk.bin'),
      Buffer.alloc(1024, 1),
    )
    await writeFile(join(dir, 'agentweave/.DS_Store'), 'mac-junk')
    await writeFile(
      join(dir, 'agentweave/plugin.json'),
      JSON.stringify({
        name: 'yliu-skills',
        displayName: 'Yliu Skills',
        description: 'Reusable skills',
        license: 'MIT',
        category: 'Productivity',
        suggestedPrompts: ['Commit changes'],
      }),
    )
    await writeFile(
      join(dir, 'agentweave/skills/commit/SKILL.md'),
      '---\nname: commit\ndescription: Commit cleanly\n---\n\nCommit.\n',
    )
    await writeFile(
      join(dir, 'agentweave/skills/commit/agents/openai.yaml'),
      'interface:\n  display_name: Commit\n',
    )
    await writeFile(
      join(dir, 'agentweave/skills/commit/scripts/helper.test.sh'),
      'echo test\n',
    )
    await writeFile(
      join(dir, 'agentweave.config.ts'),
      `
export default {
  outDir: 'dist',
  marketplace: {
    enabled: true,
    location: 'root',
    name: 'yliu-marketplace',
    displayName: 'Yliu Plugins',
    category: 'Productivity',
  },
  copy: ['LICENSE'],
  exclude: ['**/*.test.sh'],
}
`,
    )

    // 1. Default build inherits version from package.json & emits root marketplaces
    const manifest = await buildPluginProject({ from: dir })
    expect(manifest.pluginVersion).toBe('0.3.0')

    const codexMarket = JSON.parse(
      await readFile(join(dir, '.agents/plugins/marketplace.json'), 'utf8'),
    )
    expect(codexMarket.plugins[0].source.path).toBe('./dist/codex/yliu-skills')
    const claudeMarket = JSON.parse(
      await readFile(join(dir, '.claude-plugin/marketplace.json'), 'utf8'),
    )
    expect(claudeMarket.plugins[0].source).toBe('./dist/claude/yliu-skills')
    const cursorMarket = JSON.parse(
      await readFile(join(dir, '.cursor-plugin/marketplace.json'), 'utf8'),
    )
    expect(cursorMarket.plugins[0].source).toBe('dist/cursor/yliu-skills')

    // 2. agents/openai.yaml stays strictly on codex; excluded *.test.sh and .DS_Store removed everywhere
    expect(
      await readFile(
        join(dir, 'dist/codex/yliu-skills/skills/commit/agents/openai.yaml'),
        'utf8',
      ),
    ).toContain('display_name: Commit')
    for (const target of ['claude', 'cursor', 'antigravity']) {
      await expect(
        stat(
          join(
            dir,
            `dist/${target}/yliu-skills/skills/commit/agents/openai.yaml`,
          ),
        ),
      ).rejects.toThrow()
    }
    await expect(
      stat(
        join(
          dir,
          'dist/codex/yliu-skills/skills/commit/scripts/helper.test.sh',
        ),
      ),
    ).rejects.toThrow()
    await expect(
      stat(join(dir, 'dist/codex/yliu-skills/.DS_Store')),
    ).rejects.toThrow()

    // 3. Clean manifests: suggestedPrompts stays on antigravity & codex extensions['com.openai'].interface.defaultPrompt, not leaked on claude/cursor/top-level codex
    const codexPkg = JSON.parse(
      await readFile(join(dir, 'dist/codex/yliu-skills/plugin.json'), 'utf8'),
    )
    expect(codexPkg.suggestedPrompts).toBeUndefined()
    expect(codexPkg.interface).toBeUndefined()
    expect(codexPkg.extensions['com.openai'].interface.defaultPrompt).toEqual([
      'Commit changes',
    ])
    const claudePkg = JSON.parse(
      await readFile(
        join(dir, 'dist/claude/yliu-skills/.claude-plugin/plugin.json'),
        'utf8',
      ),
    )
    expect(claudePkg.suggestedPrompts).toBeUndefined()
    const cursorPkg = JSON.parse(
      await readFile(
        join(dir, 'dist/cursor/yliu-skills/.cursor-plugin/plugin.json'),
        'utf8',
      ),
    )
    expect(cursorPkg.suggestedPrompts).toBeUndefined()
    const agyPkg = JSON.parse(
      await readFile(
        join(dir, 'dist/antigravity/yliu-skills/plugin.json'),
        'utf8',
      ),
    )
    expect(agyPkg.suggestedPrompts).toEqual(['Commit changes'])

    // 4. CLI --version overrides version across all manifests & marketplaces
    const logs: string[] = []
    await runCoreCli(
      ['build', dir, '--version', '0.3.0+git.abc123', '--json'],
      {
        log: (line) => logs.push(line),
      },
    )
    const cliManifest = JSON.parse(logs.join('\n'))
    expect(cliManifest.pluginVersion).toBe('0.3.0+git.abc123')
    const claudeUpdated = JSON.parse(
      await readFile(
        join(dir, 'dist/claude/yliu-skills/.claude-plugin/plugin.json'),
        'utf8',
      ),
    )
    expect(claudeUpdated.version).toBe('0.3.0+git.abc123')

    // 5. CLI --out .. is rejected consistently with config.outDir validation
    await expect(
      runCoreCli(['build', dir, '--out', '..'], { log: () => {} }),
    ).rejects.toThrow('outDir 不能包含 ..')
  })

  it('rejects SKILL.md frontmatter description longer than 1024 characters during build', async () => {
    const dir = await makeTempDir('aw-skill-desc-limit-')
    await mkdir(join(dir, 'agentweave/skills/verbose'), { recursive: true })
    await writeFile(
      join(dir, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'desc-kit', version: '1.0.0' }),
    )
    const tooLong = 'a'.repeat(1025)
    await writeFile(
      join(dir, 'agentweave/skills/verbose/SKILL.md'),
      `---\nname: verbose\ndescription: ${tooLong}\n---\n\nBody\n`,
    )
    await expect(
      buildPluginProject({ from: dir, targets: ['cursor'] }),
    ).rejects.toThrow('description 最多 1024 个字符；当前 1025 个字符')

    const exactLimit = 'a'.repeat(1024)
    await writeFile(
      join(dir, 'agentweave/skills/verbose/SKILL.md'),
      `---\nname: verbose\ndescription: ${exactLimit}\n---\n\nBody\n`,
    )
    const manifest = await buildPluginProject({
      from: dir,
      targets: ['cursor'],
    })
    expect(manifest.targets).toHaveLength(1)
  })
})
