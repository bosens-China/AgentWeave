import { encodeBase64, encodeJson } from '@agentweave/core'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  installExternalAdapter,
  loadExternalAdapters,
  saveExternalAdapter,
} from '../../adapters/external/external.js'
import { parseGithubUrl, selectedScope } from '../../central/github/github.js'
import { createRepository } from '../../central/index.js'
import { discoverResources } from '../../central/plugin/plugin-discover.js'
import { githubCandidates } from '../../central/github/repository-github.js'
import { makeTempDir, exec, cliEntry, tsxBin } from './fixture.js'

describe('core build CLI, zero-code pluginSpec adapters, and CI discovery dedup', () => {
  it('builds for the installed Pi adapter via agentweave build --target pi', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const sourceDir = join(dir, 'plugin-src')
    const piAdapterDir = resolve(
      import.meta.dirname,
      '../../../../../packages/adapter-pi',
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
      await readFile(join(sourceDir, 'pi/pi-ready/package.json'), 'utf8'),
    )
    expect(pkg).toMatchObject({
      name: 'pi-ready',
      version: '1.2.3',
      pi: { skills: ['./skills'] },
    })
    expect(
      await readFile(join(sourceDir, 'pi/pi-ready/pi-extra.txt'), 'utf8'),
    ).toBe('pi private file\n')
  })

  it('enforces 3-tier discovery without antigravity swallowing Tier 3 or short-circuiting monorepo external adapters', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const piAdapterDir = resolve(
      import.meta.dirname,
      '../../../../../packages/adapter-pi',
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
