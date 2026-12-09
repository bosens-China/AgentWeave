import {
  BUILD_MANIFEST_FILE,
  buildPluginProject,
  encodeBase64,
  encodeJson,
} from '@agentweave/core'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  installExternalAdapter,
  loadExternalAdapters,
  saveExternalAdapter,
} from '../adapters/external.js'
import { readTree } from '../adapters/files.js'
import { applySync, previewSync, scanTargets } from '../adapters/index.js'
import { parseGithubUrl, selectedScope } from '../central/github.js'
import { createRepository } from '../central/index.js'
import { discoverResources } from '../central/plugin-discover.js'
import { githubCandidates } from '../central/repository-github.js'

const exec = promisify(execFile)
const cliEntry = resolve(import.meta.dirname, '../cli.ts')
const tsxBin = resolve(import.meta.dirname, '../../../../node_modules/.bin/tsx')
const tempDirs: string[] = []

async function makeTempDir(prefix = 'agentweave-core-cli-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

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
    expect(distDiscovered[0].sourcePath).toBe('codex/dedup-kit')
  })

  it('builds directly for installed JS adapter (examples/pi-adapter) via agentweave build --target pi', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const sourceDir = join(dir, 'plugin-src')
    const piAdapterDir = resolve(
      import.meta.dirname,
      '../../../../examples/pi-adapter',
    )
    await installExternalAdapter(repo, piAdapterDir)

    await mkdir(join(sourceDir, 'agentweave/skills/hello'), { recursive: true })
    await mkdir(join(sourceDir, 'agentweave/.pi'), { recursive: true })
    await writeFile(
      join(sourceDir, 'agentweave/plugin.json'),
      JSON.stringify({
        name: 'pi-ready',
        version: '1.2.3',
        description: 'Pi ready',
      }),
    )
    await writeFile(
      join(sourceDir, 'agentweave/skills/hello/SKILL.md'),
      '---\nname: hello\ndescription: Hello\n---\n\nHi\n',
    )
    await writeFile(
      join(sourceDir, 'agentweave/.pi/pi-extra.txt'),
      'pi private file\n',
    )

    const { stdout } = await exec(
      tsxBin,
      [
        cliEntry,
        'build',
        sourceDir,
        '--root',
        repo,
        '--target',
        'pi',
        '--json',
      ],
      { env: { ...process.env, AGENTWEAVE_HOME: repo } },
    )
    const manifest = JSON.parse(stdout)
    expect(
      manifest.targets.map((t: { targetId: string }) => t.targetId),
    ).toEqual(['pi'])
    const pkg = JSON.parse(
      await readFile(join(sourceDir, 'dist/pi/pi-ready/package.json'), 'utf8'),
    )
    expect(pkg).toMatchObject({
      name: 'pi-ready',
      version: '1.2.3',
      pi: { skills: ['./skills'] },
    })
    expect(
      await readFile(join(sourceDir, 'dist/pi/pi-ready/pi-extra.txt'), 'utf8'),
    ).toBe('pi private file\n')
  })

  it('enforces 3-tier discovery without antigravity swallowing Tier 3 or short-circuiting monorepo external adapters', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const piAdapterDir = resolve(
      import.meta.dirname,
      '../../../../examples/pi-adapter',
    )
    await installExternalAdapter(repo, piAdapterDir)
    await saveExternalAdapter(repo, {
      id: 'acme',
      name: 'Acme',
      root: '~/.acme',
      instructions: '~/.acme/ACME.md',
      mcp: {
        path: '~/.acme/acme-config.json',
        key: 'mcpServers',
        format: 'jsonc',
        variant: 'standard',
      },
      pluginSpec: {
        installDir: '~/.acme/plugins',
        manifestPath: 'plugin.json',
        mcpPath: 'acme-mcp.json',
      },
    })
    const adapters = await loadExternalAdapters(repo)

    // 1) Root plugin.json + acme-mcp.json MUST reach Tier 3 acme (not be swallowed by Antigravity in Tier 2)
    const acmeFiles = {
      'plugin.json': encodeJson({ name: 'acme-kit' }),
      'acme-mcp.json': encodeJson({
        mcpServers: { docs: { url: 'https://acme.test/mcp' } },
      }),
    }
    const acmeFound = discoverResources(
      acmeFiles,
      {},
      'acme-kit',
      undefined,
      undefined,
      adapters,
    )
    expect(acmeFound).toHaveLength(1)
    expect(acmeFound[0]).toMatchObject({
      kind: 'plugin',
      id: 'acme-kit',
      components: [expect.objectContaining({ kind: 'mcp', id: 'docs' })],
    })

    // 2) Monorepo with BOTH a Tier 2 Claude plugin AND a Tier 3 Pi package discovers BOTH
    const monoFiles = {
      'plugins/claude-kit/.claude-plugin/plugin.json': encodeJson({
        name: 'claude-kit',
      }),
      'plugins/claude-kit/skills/c-skill/SKILL.md': encodeBase64(
        '---\nname: c-skill\ndescription: Claude skill\n---\nHi\n',
      ),
      'packages/pi-kit/package.json': encodeJson({
        name: 'pi-kit',
        version: '1.0.0',
        pi: { skills: ['./skills'] },
      }),
      'packages/pi-kit/skills/p-skill/SKILL.md': encodeBase64(
        '---\nname: p-skill\ndescription: Pi skill\n---\nHi\n',
      ),
    }
    const monoFound = discoverResources(
      monoFiles,
      {},
      'mono',
      undefined,
      undefined,
      adapters,
    )
    expect(
      monoFound
        .filter((r) => r.kind === 'plugin')
        .map((r) => r.id)
        .sort(),
    ).toEqual(['claude-kit', 'pi-kit'])

    // 3) selectedScope accepts external adapter instructions, mcp, and package.json
    const parsedInst = parseGithubUrl(
      'https://github.com/o/r/blob/main/ACME.md',
    )
    expect(
      selectedScope(
        { ...parsedInst, revision: 'a'.repeat(40), path: 'ACME.md' },
        adapters,
      ),
    ).toMatchObject({ only: 'instructions', exact: 'ACME.md' })

    const parsedMcp = parseGithubUrl(
      'https://github.com/o/r/blob/main/acme-config.json',
    )
    expect(
      selectedScope(
        { ...parsedMcp, revision: 'a'.repeat(40), path: 'acme-config.json' },
        adapters,
      ),
    ).toMatchObject({ only: 'mcp', exact: 'acme-config.json' })

    const parsedPi = parseGithubUrl(
      'https://github.com/o/r/blob/main/packages/pi-kit/package.json',
    )
    expect(
      selectedScope(
        {
          ...parsedPi,
          revision: 'a'.repeat(40),
          path: 'packages/pi-kit/package.json',
        },
        adapters,
      ),
    ).toMatchObject({ only: 'plugin', directory: 'packages/pi-kit' })

    // 4) Same-name twin manifests (.codex-plugin + .claude-plugin) in the same repo
    //    are both discovered in priority order with unique candidate IDs, and default addGithub picks 1 winner.
    const twinFiles = {
      '.codex-plugin/plugin.json': encodeJson({
        name: 'twin-kit',
        description: 'Codex version',
      }),
      '.claude-plugin/plugin.json': encodeJson({
        name: 'twin-kit',
        description: 'Claude version',
      }),
      'skills/hello/SKILL.md': encodeBase64(
        '---\nname: hello\ndescription: Hello\n---\n\nHi\n',
      ),
    }
    const twins = discoverResources(twinFiles, {}, 'twin-kit')
    expect(twins.map((r) => [r.id, r.format])).toEqual([
      ['twin-kit', 'codex'],
      ['twin-kit', 'claude'],
    ])
    const candidates = githubCandidates(
      { id: 'gh-twin', url: 'https://github.com/o/twin' },
      twins,
    )
    expect(new Set(candidates.map((c) => c.id)).size).toBe(2)

    const ghRepo = createRepository(join(dir, 'gh-repo'), {
      github: {
        inspect: async () => ({
          ...parseGithubUrl('https://github.com/o/twin'),
          revision: 'a'.repeat(40),
          path: '',
        }),
        read: async () => ({ resources: twins, warnings: [] }),
      },
    })
    const added = await ghRepo.addGithub('https://github.com/o/twin')
    expect(added.keys).toEqual(['plugin:twin-kit'])
    const stored = await ghRepo.list()
    expect(stored).toHaveLength(1)
    expect(stored[0].format).toBe('codex')
  })
})
