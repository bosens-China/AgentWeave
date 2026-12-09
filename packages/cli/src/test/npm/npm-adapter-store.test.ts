import { encodeBase64, encodeJson } from '@agentweave/core'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  installExternalAdapter,
  loadExternalAdapters,
} from '../../adapters/external/external.js'
import { applySync, previewSync, scanTargets } from '../../adapters/index.js'
import {
  installNpmAdapter,
  isValidNpmAdapterPackageName,
  searchNpmAdapters,
} from '../../adapters/external/npm-adapters.js'
import { discoverResources } from '../../central/plugin/plugin-discover.js'

const exec = promisify(execFile)
const piAdapterDir = resolve(
  import.meta.dirname,
  '../../../../../packages/adapter-pi',
)
const tempDirs: string[] = []

async function makeTempDir(prefix = 'agentweave-npm-store-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

describe('3-tier discovery priority and npm adapter marketplace', () => {
  it('follows strict 3-tier discovery: agentweave/ > built-in 4 > installed external adapters', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')

    // Install Pi adapter (with discoverPlugin hook) + custom pure-TS pluginSpec adapter
    await installExternalAdapter(repo, piAdapterDir)
    const customDir = join(dir, 'myagent-adapter')
    await mkdir(customDir, { recursive: true })
    await writeFile(
      join(customDir, 'index.ts'),
      `import { defineAdapter } from '@agentweave/core'
export default defineAdapter({
  id: 'myagent',
  name: 'MyAgent',
  root: '~/.myagent',
  pluginSpec: {
    installDir: '~/.myagent/plugins',
    manifestPath: '.myagent-plugin/plugin.json',
    mcpPath: 'mcp.json',
  },
})
`,
    )
    await installExternalAdapter(repo, customDir)
    const externalAdapters = await loadExternalAdapters(repo)

    // Tier 1: agentweave/ wins over built-in .claude-plugin/ in the same repo
    const tier1Files = {
      'agentweave/plugin.json': encodeJson({
        name: 'canonical-kit',
        version: '1.0.0',
        description: 'Canonical source',
      }),
      'agentweave/skills/hi/SKILL.md': encodeBase64(
        '---\nname: hi\ndescription: Hi\n---\n\nHi\n',
      ),
      'dist/claude/canonical-kit/.claude-plugin/plugin.json': encodeJson({
        name: 'canonical-kit',
      }),
      'dist/claude/canonical-kit/skills/hi/SKILL.md': encodeBase64(
        '---\nname: hi\ndescription: Hi\n---\n\nHi\n',
      ),
    }
    const tier1 = discoverResources(
      tier1Files,
      {},
      'repo',
      undefined,
      undefined,
      externalAdapters,
    )
    expect(tier1).toHaveLength(1)
    expect(tier1[0].id).toBe('canonical-kit')
    expect(tier1[0].sourcePath).toBe('agentweave')

    // Tier 2: built-in Claude plugin wins when no agentweave/ dir exists
    const tier2Files = {
      '.claude-plugin/plugin.json': encodeJson({ name: 'claude-only' }),
      'skills/lint/SKILL.md': encodeBase64(
        '---\nname: lint\ndescription: Lint\n---\n\nLint\n',
      ),
    }
    const tier2 = discoverResources(
      tier2Files,
      {},
      'repo',
      undefined,
      undefined,
      externalAdapters,
    )
    expect(tier2).toHaveLength(1)
    expect(tier2[0].id).toBe('claude-only')
    expect(tier2[0].format).toBe('claude')

    // Tier 3a: declarative pluginSpec adapter discovers foreign repo (.myagent-plugin/plugin.json)
    const tier3SpecFiles = {
      '.myagent-plugin/plugin.json': encodeJson({ name: 'foreign-kit' }),
      'skills/run/SKILL.md': encodeBase64(
        '---\nname: run\ndescription: Run\n---\n\nRun\n',
      ),
    }
    const tier3Spec = discoverResources(
      tier3SpecFiles,
      {},
      'repo',
      undefined,
      undefined,
      externalAdapters,
    )
    expect(tier3Spec).toHaveLength(1)
    expect(tier3Spec[0].id).toBe('foreign-kit')

    // Tier 3b: Pi adapter's discoverPlugin hook discovers a Pi-only GitHub package
    const piRepoFiles = {
      'package.json': encodeJson({
        name: '@team/pi-toolbox',
        version: '0.2.0',
        description: 'Pi tools',
        pi: { skills: ['./skills'] },
      }),
      'skills/notes/SKILL.md': encodeBase64(
        '---\nname: notes\ndescription: Notes\n---\n\nTake notes\n',
      ),
    }
    const tier3Pi = discoverResources(
      piRepoFiles,
      {},
      'repo',
      undefined,
      undefined,
      externalAdapters,
    )
    expect(tier3Pi).toHaveLength(1)
    expect(tier3Pi[0].id).toBe('pi-toolbox')
    expect(tier3Pi[0].components?.map((c) => c.id)).toEqual(['notes'])
  })

  it('validates npm adapter prefix, searches registry, and safely installs tarball without lifecycle scripts', async () => {
    expect(isValidNpmAdapterPackageName('agentweave-adapter-pi')).toBe(true)
    expect(isValidNpmAdapterPackageName('@agentweave/adapter-windsurf')).toBe(
      true,
    )
    expect(
      isValidNpmAdapterPackageName('@acme/agentweave-adapter-windsurf'),
    ).toBe(false)
    expect(isValidNpmAdapterPackageName('lodash')).toBe(false)
    expect(isValidNpmAdapterPackageName('../agentweave-adapter-evil')).toBe(
      false,
    )

    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')
    await mkdir(join(home, '.novacli'), { recursive: true })

    // Build a pure-TS npm tarball (`package/package.json` + `package/index.ts`, no JS/adapter.json!)
    const pkgParent = join(dir, 'pkg-build')
    const pkgDir = join(pkgParent, 'package')
    await mkdir(pkgDir, { recursive: true })
    await writeFile(
      join(pkgDir, 'package.json'),
      JSON.stringify({
        name: 'agentweave-adapter-novacli',
        version: '1.0.0',
        type: 'module',
        exports: { '.': './index.ts' },
      }),
    )
    await writeFile(
      join(pkgDir, 'index.ts'),
      `import { defineAdapter } from '@agentweave/core'
export default defineAdapter({
  id: 'novacli',
  name: 'Nova CLI',
  root: '~/.novacli',
  pluginSpec: {
    installDir: '~/.novacli/plugins',
    manifestPath: 'nova.plugin.json',
    mcpPath: 'nova.mcp.json',
    rulesFormat: 'antigravity',
  },
  detectPaths: ['~/.novacli'],
})
`,
    )
    const tgzPath = join(dir, 'agentweave-adapter-novacli-1.0.0.tgz')
    await exec('tar', ['-czf', tgzPath, '-C', pkgParent, 'package'])
    const tgzBytes = await readFile(tgzPath)

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/-/v1/search')) {
        return new Response(
          JSON.stringify({
            objects: [
              {
                package: {
                  name: 'agentweave-adapter-novacli',
                  version: '1.0.0',
                  description: 'Nova CLI adapter',
                  author: { name: 'yliu' },
                },
              },
              {
                package: {
                  name: 'unrelated-package',
                  version: '2.0.0',
                  description: 'Should be filtered out',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.endsWith('/agentweave-adapter-novacli/latest')) {
        return new Response(
          JSON.stringify({
            name: 'agentweave-adapter-novacli',
            version: '1.0.0',
            dist: {
              tarball: 'https://registry.npmjs.org/tarballs/novacli-1.0.0.tgz',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.endsWith('/novacli-1.0.0.tgz')) {
        return new Response(tgzBytes, { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    // 1. Search filters strictly to @agentweave/adapter-* and agentweave-adapter-*
    const beforeInstall = await searchNpmAdapters({
      query: 'nova',
      repositoryRoot: repo,
      fetchImpl: mockFetch,
    })
    expect(beforeInstall.items).toHaveLength(1)
    expect(beforeInstall.items[0]).toMatchObject({
      name: 'agentweave-adapter-novacli',
      version: '1.0.0',
      source: 'community',
      description: 'Nova CLI adapter',
    })
    expect(beforeInstall.items[0].installed).toBeUndefined()

    // 2. Reject non-prefix package name
    await expect(
      installNpmAdapter(repo, 'lodash', { fetchImpl: mockFetch }),
    ).rejects.toThrow('agentweave-adapter-')

    // 3. Install from npm tarball
    const saved = await installNpmAdapter(repo, 'agentweave-adapter-novacli', {
      fetchImpl: mockFetch,
    })
    expect(saved).toMatchObject({
      id: 'novacli',
      name: 'Nova CLI',
      pluginSupport: 'full',
      npmPackage: 'agentweave-adapter-novacli',
      npmVersion: '1.0.0',
    })

    // 4. Subsequent search marks it as installed
    const afterInstall = await searchNpmAdapters({
      query: 'nova',
      repositoryRoot: repo,
      fetchImpl: mockFetch,
    })
    expect(afterInstall.items[0].installed).toBe(true)
    expect(afterInstall.items[0].installedId).toBe('novacli')

    // 5. Newly installed npm adapter immediately works for sync & scan!
    const pluginResource = {
      kind: 'plugin' as const,
      id: 'hello-kit',
      name: 'hello-kit',
      format: 'portable' as const,
      files: {
        'plugin.json': encodeJson({ name: 'hello-kit', version: '1.0.0' }),
        'skills/greet/SKILL.md': encodeBase64(
          '---\nname: greet\ndescription: Greet\n---\n\nHello!\n',
        ),
        'rules/base.md': encodeBase64('Be nice.\n'),
      },
      components: [
        {
          kind: 'skill' as const,
          id: 'greet',
          name: 'greet',
          files: {
            'SKILL.md': encodeBase64(
              '---\nname: greet\ndescription: Greet\n---\n\nHello!\n',
            ),
          },
        },
      ],
    }

    const plan = await previewSync({
      home,
      repositoryRoot: repo,
      targetId: 'novacli',
      kinds: ['plugin'],
      resources: [pluginResource],
    })
    expect(plan.changes).toHaveLength(1)
    await applySync({
      home,
      repositoryRoot: repo,
      targetId: 'novacli',
      kinds: ['plugin'],
      resources: [pluginResource],
      revision: plan.revision,
    })

    const manifest = JSON.parse(
      await readFile(
        join(home, '.novacli/plugins/hello-kit/nova.plugin.json'),
        'utf8',
      ),
    )
    expect(manifest.name).toBe('hello-kit')

    const scanned = await scanTargets({
      home,
      repositoryRoot: repo,
      targetIds: ['novacli'],
    })
    expect(
      scanned.candidates.some(
        (c) => c.resource.kind === 'plugin' && c.resource.id === 'hello-kit',
      ),
    ).toBe(true)
  })
})
