import {
  BUILD_MANIFEST_FILE,
  buildPluginProject,
  encodeBase64,
  encodeJson,
} from '@agentweave/core'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { saveExternalAdapter } from '../../adapters/external/external.js'
import { readTree } from '../../adapters/files.js'
import { applySync, previewSync, scanTargets } from '../../adapters/index.js'
import { discoverResources } from '../../central/plugin/plugin-discover.js'
import { makeTempDir, exec, cliEntry, tsxBin } from './fixture.js'

describe('core build CLI, zero-code pluginSpec adapters, and CI discovery dedup', () => {
  it('supports zero-code JSON external adapter with pluginSpec for full plugin install and scan', async () => {
    const dir = await makeTempDir()
    const home = join(dir, 'home')
    const repo = join(dir, 'repo')
    await mkdir(join(home, '.customagent'), { recursive: true })

    await saveExternalAdapter(repo, {
      id: 'customagent',
      name: 'Custom Agent',
      root: '~/.customagent',
      pluginSpec: {
        installDir: '~/.customagent/plugins',
        manifestPath: '.custom-plugin/plugin.json',
        mcpPath: 'mcp_servers.json',
        mcpVariant: 'antigravity',
        rulesFormat: 'antigravity',
        supportsAgents: true,
      },
      detectPaths: ['~/.customagent'],
    })

    const pluginResource = {
      kind: 'plugin' as const,
      id: 'my-kit',
      name: 'my-kit',
      format: 'portable' as const,
      files: {
        'plugin.json': encodeJson({
          name: 'my-kit',
          version: '1.0.0',
          description: 'Multi-platform source kit',
        }),
        'skills/lint/SKILL.md': encodeBase64(
          '---\nname: lint\ndescription: Lint code\n---\n\nRun lint.\n',
        ),
        'mcp.json': encodeJson({
          mcpServers: {
            docs: { url: 'https://docs.example.com/mcp' },
          },
        }),
        'agents/reviewer.md': encodeBase64('# Reviewer\n'),
        'rules/style.md': encodeBase64('Always prefer small functions.\n'),
        '.customagent/hooks.json': encodeJson({ customHook: true }),
      },
      components: [
        {
          kind: 'skill' as const,
          id: 'lint',
          name: 'lint',
          files: {
            'SKILL.md': encodeBase64(
              '---\nname: lint\ndescription: Lint code\n---\n\nRun lint.\n',
            ),
          },
        },
        {
          kind: 'mcp' as const,
          id: 'docs',
          name: 'docs',
          config: { url: 'https://docs.example.com/mcp' },
        },
      ],
    }

    const plan = await previewSync({
      home,
      repositoryRoot: repo,
      targetId: 'customagent',
      kinds: ['plugin'],
      resources: [pluginResource],
    })
    expect(plan.changes).toHaveLength(1)
    expect(plan.changes[0]).toMatchObject({
      action: 'add',
      kind: 'plugin',
      key: 'plugin:my-kit',
    })

    await applySync({
      home,
      repositoryRoot: repo,
      targetId: 'customagent',
      kinds: ['plugin'],
      resources: [pluginResource],
      revision: plan.revision,
    })

    const installedRoot = join(home, '.customagent/plugins/my-kit')
    const manifest = JSON.parse(
      await readFile(join(installedRoot, '.custom-plugin/plugin.json'), 'utf8'),
    )
    expect(manifest.name).toBe('my-kit')

    const mcp = JSON.parse(
      await readFile(join(installedRoot, 'mcp_servers.json'), 'utf8'),
    )
    expect(mcp.mcpServers.docs.serverUrl).toBe('https://docs.example.com/mcp')

    const ruleText = await readFile(
      join(installedRoot, 'rules/AGENTS.md'),
      'utf8',
    )
    expect(ruleText).toBe('Always prefer small functions.\n')

    const hook = JSON.parse(
      await readFile(join(installedRoot, 'hooks.json'), 'utf8'),
    )
    expect(hook.customHook).toBe(true)

    const agentText = await readFile(
      join(installedRoot, 'agents/reviewer.md'),
      'utf8',
    )
    expect(agentText).toBe('# Reviewer\n')

    // Scanning the customagent target reads the installed plugin back cleanly
    const scanned = await scanTargets({
      home,
      repositoryRoot: repo,
      targetIds: ['customagent'],
    })
    expect(scanned.warnings).toEqual([])
    const pluginCandidate = scanned.candidates.find(
      (c) => c.resource.kind === 'plugin' && c.resource.id === 'my-kit',
    )
    expect(pluginCandidate).toBeDefined()
    expect(
      pluginCandidate?.resource.components
        ?.map((c) => `${c.kind}:${c.id}`)
        .sort(),
    ).toEqual(['mcp:docs', 'skill:lint'])

    // Re-previewing shows no pending changes (aligned)
    const alignedPlan = await previewSync({
      home,
      repositoryRoot: repo,
      targetId: 'customagent',
      kinds: ['plugin'],
      resources: [pluginResource],
    })
    expect(alignedPlan.changes).toHaveLength(0)
  })

  it('runs agentweave build CLI command including external pluginSpec targets', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const sourceDir = join(dir, 'plugin-src')
    await mkdir(join(sourceDir, 'skills/hello'), { recursive: true })
    await mkdir(join(sourceDir, 'rules'), { recursive: true })
    await mkdir(join(sourceDir, '.antigravity'), { recursive: true })

    await saveExternalAdapter(repo, {
      id: 'acme',
      name: 'Acme Agent',
      root: '~/.acme',
      pluginSpec: {
        installDir: '~/.acme/plugins',
        manifestPath: 'acme.plugin.json',
        mcpPath: 'acme.mcp.json',
      },
    })

    await writeFile(
      join(sourceDir, 'plugin.json'),
      JSON.stringify({
        name: 'starter-kit',
        version: '0.1.0',
        description: 'Starter kit',
      }),
    )
    await writeFile(
      join(sourceDir, 'skills/hello/SKILL.md'),
      '---\nname: hello\ndescription: Hello\n---\n\nHi\n',
    )
    await writeFile(join(sourceDir, 'rules/base.md'), 'Keep PRs small.\n')
    await writeFile(
      join(sourceDir, '.antigravity/hooks.json'),
      JSON.stringify({ hooks: [] }),
    )

    const { stdout } = await exec(
      tsxBin,
      [
        cliEntry,
        'build',
        sourceDir,
        '--root',
        repo,
        '--out',
        'release',
        '--target',
        'codex',
        '--target',
        'antigravity',
        '--target',
        'acme',
        '--marketplace',
        '--json',
      ],
      { env: { ...process.env, AGENTWEAVE_HOME: repo } },
    )

    const result = JSON.parse(stdout)
    expect(result.pluginName).toBe('starter-kit')
    expect(result.outDir).toBe('release')
    expect(result.marketplace).toBe(true)
    expect(result.targets.map((t: { targetId: string }) => t.targetId)).toEqual(
      ['codex', 'antigravity', 'acme'],
    )

    expect(result.targets).toContainEqual(
      expect.objectContaining({
        targetId: 'acme',
        install: expect.objectContaining({
          supported: true,
          method: 'package',
        }),
      }),
    )

    const acmeManifest = JSON.parse(
      await readFile(
        join(sourceDir, 'release/acme/starter-kit/acme.plugin.json'),
        'utf8',
      ),
    )
    expect(acmeManifest.name).toBe('starter-kit')
    const agyHooks = await readFile(
      join(sourceDir, 'release/antigravity/starter-kit/hooks.json'),
      'utf8',
    )
    expect(JSON.parse(agyHooks)).toEqual({ hooks: [] })
  })

  it('deduplicates CI build outputs during repository discovery', async () => {
    const dir = await makeTempDir()
    await mkdir(join(dir, 'skills/hello'), { recursive: true })
    await writeFile(
      join(dir, 'agentweave.config.ts'),
      `export default { outDir: 'dist', targets: ['codex', 'claude', 'cursor', 'antigravity'] }\n`,
    )
    await writeFile(
      join(dir, 'plugin.json'),
      JSON.stringify({
        name: 'dedup-kit',
        version: '1.0.0',
        description: 'Dedup test',
      }),
    )
    await writeFile(
      join(dir, 'skills/hello/SKILL.md'),
      '---\nname: hello\ndescription: Hello\n---\n\nHi\n',
    )

    await buildPluginProject({ from: dir })

    // 1) Repo containing BOTH source root and dist/ -> only discovers canonical source (1 plugin)
    const fullTree = await readTree(dir, { maxFiles: Infinity })
    const fullDiscovered = discoverResources(
      fullTree.files,
      fullTree.modes ?? {},
      'dedup-kit',
    )
    expect(fullDiscovered.filter((r) => r.kind === 'plugin')).toHaveLength(1)
    expect(fullDiscovered[0].sourcePath).toBe('')

    // 2) Output-only repo containing ONLY dist/ + agentweave-build.json -> discovers 1 canonical target (not 4)
    const distTree = await readTree(join(dir, 'dist'), { maxFiles: Infinity })
    expect(Object.hasOwn(distTree.files, BUILD_MANIFEST_FILE)).toBe(true)
    const distDiscovered = discoverResources(
      distTree.files,
      distTree.modes ?? {},
      'dedup-kit',
    )
    expect(distDiscovered.filter((r) => r.kind === 'plugin')).toHaveLength(1)
    expect(distDiscovered[0].sourcePath).toBe('cursor/dedup-kit')
  })
})
