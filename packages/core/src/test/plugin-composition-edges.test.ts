import { COMPOSITION_LOCK_FILE } from '@agentweave/protocol'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CORE_PACKAGE_VERSION } from '../adapter.js'
import { readCompositionLock } from '../compose/cache-lock.js'
import { composePluginSources } from '../compose/merge.js'
import { fetchRemoteImport, selectRemoteRevision } from '../compose/remote.js'
import { locateSkillsFromPaths } from '../compose/skills-discovery.js'
import { extractGitSkillsOnlySource } from '../compose/skills-discovery-io.js'
import {
  assertSourceCompatibility,
  getCoreVersion,
  resolvePluginImports,
} from '../compose/spec.js'
import { loadLocalOverrides } from '../config.js'
import { encodeBase64, encodeJson, readPluginSource } from '../source/source.js'
import { makeTempDir } from './core-fixture.js'

describe('Plugin composition security & edge-case guards', () => {
  it('follows npm SemVer prerelease semantics when matching upstream version ranges', () => {
    const refs = {
      head: '1'.repeat(40),
      branches: new Map([['main', '1'.repeat(40)]]),
      tags: new Map([
        ['v1.2.0', '2'.repeat(40)],
        ['v1.3.0-alpha.1', '3'.repeat(40)],
      ]),
    }

    const [stableSpec] = resolvePluginImports(['acme/kit@^1.0.0'])
    const stablePicked = selectRemoteRevision(stableSpec, refs)
    expect(stablePicked.resolvedRef).toBe('v1.2.0')
    expect(stablePicked.tagVersion).toBe('1.2.0')

    const [preSpec] = resolvePluginImports(['acme/kit@^1.3.0-alpha.0'])
    const prePicked = selectRemoteRevision(preSpec, refs)
    expect(prePicked.resolvedRef).toBe('v1.3.0-alpha.1')
    expect(prePicked.tagVersion).toBe('1.3.0-alpha.1')

    expect(() =>
      assertSourceCompatibility(
        { id: 'kit', name: 'kit', version: '1.3.0-alpha.1' },
        { originLabel: 'acme/kit', versionRange: '^1.0.0' },
      ),
    ).toThrow('超出当前声明的版本范围「^1.0.0」')

    expect(() =>
      assertSourceCompatibility(
        { id: 'kit', name: 'kit', version: '1.3.0-alpha.1' },
        { originLabel: 'acme/kit', versionRange: '^1.3.0-alpha.0' },
      ),
    ).not.toThrow()
  })

  it('parses ssh:// and userinfo HTTPS Git URLs without misreading @ as a version range', () => {
    const resolved = resolvePluginImports([
      'ssh://git@github.com/acme/kit.git',
      'ssh://git@github.com/acme/kit.git@^1.2.0',
      'https://user@example.com/acme/kit.git',
      'git@github.com:acme/kit.git@^2.0.0',
    ])

    expect(resolved[0].remoteUrl).toBe('ssh://git@github.com/acme/kit.git')
    expect(resolved[0].versionRange).toBeUndefined()
    expect(resolved[1]).toMatchObject({
      remoteUrl: 'ssh://git@github.com/acme/kit.git',
      versionRange: '^1.2.0',
    })
    expect(resolved[2].remoteUrl).toBe('https://user@example.com/acme/kit.git')
    expect(resolved[2].versionRange).toBeUndefined()
    expect(resolved[3]).toMatchObject({
      remoteUrl: 'git@github.com:acme/kit.git',
      versionRange: '^2.0.0',
    })
  })

  it('rejects non-HTTPS Release redirects, oversized archives, and unsafe lockfile entries', async () => {
    const [spec] = resolvePluginImports([
      { source: 'acme/kit', ref: 'v1.0.0', mode: 'release' },
    ])

    const seenUrls: string[] = []
    const downgradeFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      seenUrls.push(url)
      return new Response(null, {
        status: 302,
        headers: {
          location: 'http://github.com/acme/kit/releases/download/v1.0.0/agentweave-dist.tar.gz',
        },
      })
    }

    await expect(
      fetchRemoteImport(spec, { fetchImpl: downgradeFetch }),
    ).rejects.toThrow('仅允许通过 HTTPS 下载')
    expect(seenUrls).toHaveLength(1)

    const oversizedFetch: typeof fetch = async () =>
      new Response(new Uint8Array(4), {
        status: 200,
        headers: { 'content-length': String(200 * 1024 * 1024) },
      })
    await expect(
      fetchRemoteImport(spec, { fetchImpl: oversizedFetch }),
    ).rejects.toThrow('128 MiB 安全上限')

    const dir = await makeTempDir('agentweave-lock-guard-')
    await writeFile(
      join(dir, COMPOSITION_LOCK_FILE),
      JSON.stringify({
        version: 1,
        imports: {
          'github:acme/kit': {
            source: 'acme/kit',
            requested: 'ref:v1.0.0',
            channel: 'release',
            archiveUrl: 'http://github.com/acme/kit/agentweave-dist.tar.gz',
            integrity: `sha256-${'a'.repeat(64)}`,
          },
        },
      }),
    )
    await expect(readCompositionLock(dir)).rejects.toThrow('非 HTTPS 的 archiveUrl')

    await writeFile(
      join(dir, COMPOSITION_LOCK_FILE),
      JSON.stringify({
        version: 1,
        imports: {
          'github:acme/kit': {
            source: 'acme/kit',
            requested: 'HEAD',
            channel: 'git',
            commit: 'not-a-valid-sha',
            integrity: `sha256-${'a'.repeat(64)}`,
          },
        },
      }),
    )
    await expect(readCompositionLock(dir)).rejects.toThrow('无效的 commit SHA')

    await writeFile(
      join(dir, COMPOSITION_LOCK_FILE),
      JSON.stringify({ version: 99, entries: {} }),
    )
    await expect(readCompositionLock(dir)).rejects.toThrow(
      '请升级 @agentweave/core',
    )

    await writeFile(
      join(dir, COMPOSITION_LOCK_FILE),
      JSON.stringify({ version: 0, imports: {} }),
    )
    await expect(readCompositionLock(dir)).rejects.toThrow(
      '格式或版本不受支持',
    )
  })

  it('uses bundled CORE_PACKAGE_VERSION in getCoreVersion() instead of falling back to 0.0.0', () => {
    expect(getCoreVersion()).toBe(CORE_PACKAGE_VERSION)
    expect(getCoreVersion()).not.toBe('0.0.0')
    expect(() =>
      assertSourceCompatibility(
        { id: 'kit', name: 'kit', agentweave: '>=0.4.0' },
        { originLabel: 'kit' },
      ),
    ).not.toThrow()
  })

  it('preserves workspace ./ args in MCPs and aligns isolated runtimeFiles with ${PLUGIN_ROOT}/.agentweave-runtime/', () => {
    const upstream = readPluginSource({
      files: {
        'plugin.json': encodeJson({ name: 'tool-mcp', version: '1.0.0' }),
        'scripts/server.js': encodeBase64('console.log(1)\n'),
        '.agentweave-runtime/boot.cjs': encodeBase64('module.exports = 1\n'),
        'mcp.json': encodeJson({
          mcpServers: {
            tool: {
              command: 'node',
              args: [
                './scripts/server.js',
                '--config',
                './tsconfig.json',
                '--boot',
                '${PLUGIN_ROOT}/.agentweave-runtime/boot.cjs',
              ],
              env: {
                OUT_DIR: './dist',
              },
            },
          },
        }),
      },
    })
    const host = readPluginSource({
      files: {
        'plugin.json': encodeJson({ name: 'host-kit', version: '1.0.0' }),
      },
    })

    const composed = composePluginSources({
      upstreams: [{ originLabel: 'acme/tool-mcp', namespace: 'tool-mcp', source: upstream }],
      host,
    })

    const server = composed.mcps.find((m) => m.id === 'tool')!.config
    expect(server).toEqual({
      command: 'node',
      args: [
        '${PLUGIN_ROOT}/_modules/tool-mcp/scripts/server.js',
        '--config',
        './tsconfig.json',
        '--boot',
        '${PLUGIN_ROOT}/.agentweave-runtime/_modules/tool-mcp/boot.cjs',
      ],
      env: {
        OUT_DIR: './dist',
      },
    })
    expect(composed.runtimeFiles?.files['_modules/tool-mcp/boot.cjs']).toBeDefined()
  })

  it('prioritizes skills.sh.json containers and matches include.skills consistently by resolved frontmatter name', async () => {
    const located = locateSkillsFromPaths(
      [
        '.claude/skills/shared/SKILL.md',
        'agentweave/skills/shared/SKILL.md',
      ],
      {
        fallbackId: 'repo',
        extraContainers: ['agentweave/skills'],
      },
    )
    expect(located).toHaveLength(1)
    expect(located[0].dir).toBe('agentweave/skills/shared')

    const filesByPath: Record<string, string> = {
      'skills/bar/SKILL.md': encodeBase64('---\nname: baz\ndescription: Baz\n---\nBaz\n'),
      'skills/other/SKILL.md': encodeBase64('---\nname: bar\ndescription: Real Bar\n---\nBar\n'),
    }
    const entries = Object.keys(filesByPath).map((path) => ({ path }))
    const extracted = await extractGitSkillsOnlySource({
      remoteUrl: 'https://github.com/acme/skills.git',
      fallbackId: 'skills',
      entries,
      includeSkills: ['bar'],
      readBlobs: async (selected) => ({
        files: Object.fromEntries(selected.map((s) => [s.path, filesByPath[s.path]])),
      }),
    })
    expect(extracted.skills.map((s) => s.id)).toEqual(['bar'])
  })

  it('rejects non-object overrides in agentweave.local.json instead of silently ignoring them', async () => {
    const dir = await makeTempDir('agentweave-local-bad-')
    await writeFile(
      join(dir, 'agentweave.local.json'),
      JSON.stringify({ overrides: '../wrong-type' }),
    )
    await expect(loadLocalOverrides(dir)).rejects.toThrow('overrides 字段必须是对象')
  })
})
