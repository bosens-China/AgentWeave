import {
  buildPluginProject,
  encodeBase64,
  encodeJson,
  packBuildArtifacts,
} from '@agentweave/core'
import { RELEASE_BUNDLE_FILE } from '@agentweave/protocol'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectGithub, parseGithubUrl, readGithub } from '../github/github.js'
import { discoverResources } from '../plugin/plugin-discover.js'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'agentweave-gh-release-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

describe('GitHub Releases import and hybrid plugin + standalone discovery', () => {
  it('parses owner/repo shorthand, release URLs, and explicit mode/ref/asset/subPath options', () => {
    const short = parseGithubUrl('bosens-China/my-skills')
    expect(short.url).toBe('https://github.com/bosens-china/my-skills')
    expect(short.sourceMode).toBe('auto')

    const relTag = parseGithubUrl(
      'https://github.com/bosens-China/my-skills/releases/tag/v1.0.0',
    )
    expect(relTag.sourceMode).toBe('release')
    expect(relTag.ref).toBe('v1.0.0')

    const explicitBranch = parseGithubUrl('bosens-China/my-skills', {
      mode: 'git',
      ref: 'dist',
      subPath: 'packages/kit',
    })
    expect(explicitBranch.sourceMode).toBe('git')
    expect(explicitBranch.ref).toBe('dist')
    expect(explicitBranch.subPath).toBe('packages/kit')

    const explicitRelease = parseGithubUrl('bosens-China/my-skills', {
      mode: 'release',
      ref: 'v2.0.0',
      asset: 'custom.agentweave.tar.gz',
    })
    expect(explicitRelease.sourceMode).toBe('release')
    expect(explicitRelease.ref).toBe('v2.0.0')
    expect(explicitRelease.asset).toBe('custom.agentweave.tar.gz')

    // Direct release download URL preserves directArchiveUrl only when neither ref nor asset is overridden
    const directUrl =
      'https://github.com/bosens-China/my-skills/releases/download/v1.0.0/old.agentweave.tar.gz'
    expect(parseGithubUrl(directUrl).directArchiveUrl).toBe(directUrl)
    expect(
      parseGithubUrl(directUrl, { ref: 'v2.0.0' }).directArchiveUrl,
    ).toBeUndefined()
    expect(
      parseGithubUrl(directUrl, { asset: 'new.agentweave.tar.gz' })
        .directArchiveUrl,
    ).toBeUndefined()
  })

  it('tracks rolling release tag updates across CDN redirects and supports private asset downloads via GITHUB_TOKEN', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await mkdir(join(repo, 'agentweave/skills/lint'), { recursive: true })
    await writeFile(
      join(repo, 'agentweave.config.ts'),
      `export default { outDir: 'dist', targets: ['cursor'] }\n`,
    )
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'rolling-kit', version: '1.0.0' }),
    )
    await writeFile(
      join(repo, 'agentweave/skills/lint/SKILL.md'),
      '---\nname: lint\ndescription: Lint\n---\n\nRun.\n',
    )
    await buildPluginProject({ from: repo })
    const packed = await packBuildArtifacts({
      from: join(repo, 'dist'),
      outFile: join(dir, RELEASE_BUNDLE_FILE),
    })
    const archiveBytes = await readFile(packed.archivePath)

    // 1. Rolling tag `nightly` redirects to CDN whose ETag changes on re-upload
    let cdnEtag = '"etag-build-1"'
    const rollingFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (
        init?.method === 'HEAD' &&
        url ===
          `https://github.com/acme/rolling-kit/releases/download/nightly/${RELEASE_BUNDLE_FILE}`
      ) {
        return new Response(null, {
          status: 302,
          headers: {
            location:
              'https://objects.githubusercontent.com/assets/nightly.tgz',
          },
        })
      }
      if (
        init?.method === 'HEAD' &&
        url === 'https://objects.githubusercontent.com/assets/nightly.tgz'
      ) {
        return new Response(null, { status: 200, headers: { etag: cdnEtag } })
      }
      return new Response('not found', { status: 404 })
    }

    const firstSnap = await inspectGithub('acme/rolling-kit', {
      mode: 'release',
      ref: 'nightly',
      fetchImpl: rollingFetch,
    })
    cdnEtag = '"etag-build-2"'
    const secondSnap = await inspectGithub('acme/rolling-kit', {
      mode: 'release',
      ref: 'nightly',
      fetchImpl: rollingFetch,
    })
    expect(firstSnap.revision).not.toBe(secondSnap.revision)
    expect(firstSnap.revision).toContain('release:nightly:')

    // 2. Private repo release uses API asset.url with Bearer token + Accept: application/octet-stream
    const assetApiUrl =
      'https://api.github.com/repos/acme/private-kit/releases/assets/4242'
    const prevToken = process.env.GITHUB_TOKEN
    process.env.GITHUB_TOKEN = 'ghp_cli_private_test'
    try {
      const privateFetch: typeof fetch = async (input, init) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        if (
          url ===
          'https://api.github.com/repos/acme/private-kit/releases/latest'
        ) {
          expect(headers.get('authorization')).toBe(
            'Bearer ghp_cli_private_test',
          )
          return new Response(
            JSON.stringify({
              tag_name: 'v1.0.0',
              assets: [
                {
                  id: 4242,
                  name: RELEASE_BUNDLE_FILE,
                  url: assetApiUrl,
                  updated_at: '2026-12-10T00:00:00Z',
                  browser_download_url:
                    'https://github.com/acme/private-kit/releases/download/v1.0.0/agentweave-dist.tar.gz',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (url === assetApiUrl) {
          expect(headers.get('authorization')).toBe(
            'Bearer ghp_cli_private_test',
          )
          expect(headers.get('accept')).toBe('application/octet-stream')
          return new Response(new Uint8Array(archiveBytes), { status: 200 })
        }
        return new Response('not found', { status: 404 })
      }

      const snap = await inspectGithub('acme/private-kit', {
        mode: 'release',
        fetchImpl: privateFetch,
      })
      expect(snap.downloadUrl).toBe(assetApiUrl)
      const { resources } = await readGithub(snap, { fetchImpl: privateFetch })
      expect(
        resources.some((r) => r.kind === 'plugin' && r.id === 'rolling-kit'),
      ).toBe(true)
    } finally {
      if (prevToken === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = prevToken
    }
  })

  it('auto-detects and imports a GitHub Release .tar.gz while preserving plugin rules', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await mkdir(join(repo, 'agentweave/skills/lint'), { recursive: true })
    await mkdir(join(repo, 'agentweave/rules'), { recursive: true })
    await writeFile(
      join(repo, 'agentweave.config.ts'),
      `export default { outDir: 'dist', targets: ['codex', 'claude', 'cursor', 'antigravity'] }\n`,
    )
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'kit-rel', version: '1.2.0', description: 'Kit' }),
    )
    await writeFile(
      join(repo, 'agentweave/skills/lint/SKILL.md'),
      '---\nname: lint\ndescription: Lint code\n---\n\nRun lint.\n',
    )
    await writeFile(
      join(repo, 'agentweave/rules/style.md'),
      'Always keep files under 400 lines.\n',
    )

    await buildPluginProject({ from: repo })
    const packed = await packBuildArtifacts({
      from: join(repo, 'dist'),
      outFile: join(dir, RELEASE_BUNDLE_FILE),
    })
    const archiveBytes = await readFile(packed.archivePath)

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (
        init?.method === 'HEAD' &&
        url ===
          `https://github.com/acme/kit-rel/releases/latest/download/${RELEASE_BUNDLE_FILE}`
      ) {
        return new Response(null, {
          status: 302,
          headers: {
            location: `https://github.com/acme/kit-rel/releases/download/v1.2.0/${RELEASE_BUNDLE_FILE}`,
          },
        })
      }
      if (
        init?.method === 'HEAD' &&
        url ===
          `https://github.com/acme/kit-rel/releases/download/v1.2.0/${RELEASE_BUNDLE_FILE}`
      ) {
        return new Response(null, {
          status: 200,
          headers: { etag: '"abc123def456"' },
        })
      }
      if (
        url ===
        `https://github.com/acme/kit-rel/releases/latest/download/${RELEASE_BUNDLE_FILE}`
      ) {
        return new Response(new Uint8Array(archiveBytes), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    const snapshot = await inspectGithub('acme/kit-rel', {
      fetchImpl: mockFetch,
    })
    const explicitSnapshot = await inspectGithub('acme/kit-rel', {
      mode: 'release',
      fetchImpl: mockFetch,
    })
    expect(snapshot.sourceMode).toBe('release')
    expect(snapshot.id).toBe(explicitSnapshot.id)
    expect(snapshot.revision).toContain('release:v1.2.0')

    const { resources, warnings } = await readGithub(snapshot, {
      fetchImpl: mockFetch,
    })
    expect(warnings).toEqual([])
    const plugins = resources.filter((r) => r.kind === 'plugin')
    expect(plugins).toHaveLength(1)
    expect(plugins[0].id).toBe('kit-rel')
    // Picking cursor over codex preserves rules inside the imported plugin
    expect(
      Object.keys(plugins[0].files ?? {}).some((f) => f.includes('style.mdc')),
    ).toBe(true)
  })

  it('discovers both standard plugins and external-adapter standalone skills/TOML MCP in a hybrid repo', () => {
    const files = {
      'agentweave/plugin.json': encodeJson({
        name: 'core-pack',
        version: '1.0.0',
        description: 'Standard plugin',
      }),
      'agentweave/skills/inside/SKILL.md': encodeBase64(
        '---\nname: inside\ndescription: Inside plugin\n---\n\nInside\n',
      ),
      'extra-skills/standalone/SKILL.md': encodeBase64(
        '---\nname: standalone\ndescription: Outside plugin\n---\n\nStandalone\n',
      ),
      'myagent.toml': encodeBase64(
        '[mcp_servers.docs]\nurl = "https://docs.example.test/mcp"\n',
      ),
    }

    const found = discoverResources(
      files,
      {},
      'hybrid-repo',
      undefined,
      [],
      [
        {
          config: {
            id: 'myagent',
            name: 'MyAgent',
            root: '~/.myagent',
            mcp: {
              path: '~/.myagent/myagent.toml',
              key: 'mcp_servers',
              format: 'toml',
              variant: 'codex',
            },
          },
        },
      ],
    )

    expect(found.map((r) => `${r.kind}:${r.id}`).sort()).toEqual([
      'mcp:docs',
      'plugin:core-pack',
      'skill:standalone',
    ])
  })
})
