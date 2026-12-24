import { createTarGzBuffer, packBuildArtifacts } from '@agentweave/core'
import {
  ARCHIVE_BLOBS_DIR,
  ARCHIVE_INDEX_FILE,
  RELEASE_BUNDLE_FILE,
  SOURCE_SNAPSHOT_DIR,
} from '@agentweave/protocol'
import { parseTarGzBuffer } from '@agentweave/protocol/node'
import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  acquireGitHubReleaseSource,
  extractTarGzBuffer,
  loadOrRecoverBuildArtifacts,
  parseGitHubRepo,
  runInstallerCli,
} from '../index.js'
import {
  createAndBuildPluginRepo,
  exec,
  makeTempDir,
} from './installer-fixture.js'

const gzipAsync = promisify(gzip)

function makeRawTarHeader(options: {
  name: string
  typeflag: string
  size?: number
  linkname?: string
}): Buffer {
  const header = Buffer.alloc(512, 0)
  header.write(options.name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(
    `${(options.size ?? 0).toString(8).padStart(11, '0')}\0`,
    124,
    12,
    'ascii',
  )
  header.write('00000000000\0', 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header.write(options.typeflag, 156, 1, 'ascii')
  if (options.linkname) {
    header.write(options.linkname, 157, 100, 'utf8')
  }
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  let sum = 0
  for (let i = 0; i < 512; i += 1) sum += header[i]
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

async function buildSampleArchiveBuffer(dir: string): Promise<{
  archivePath: string
  archiveBuffer: Buffer
}> {
  const repo = join(dir, 'sample-repo')
  await createAndBuildPluginRepo(repo)
  // Add an executable script into built cursor skill? Better: put it in source and rebuild.
  const scriptPath = join(repo, 'agentweave/skills/review/scripts/check-tool')
  await mkdir(join(repo, 'agentweave/skills/review/scripts'), {
    recursive: true,
  })
  await writeFile(scriptPath, '#!/bin/sh\necho ok\n')
  if (process.platform !== 'win32') {
    await chmod(scriptPath, 0o755)
  }
  await createAndBuildPluginRepo(repo)
  const packed = await packBuildArtifacts({
    from: repo,
    outFile: join(dir, RELEASE_BUNDLE_FILE),
  })
  const archiveBuffer = await readFile(packed.archivePath)
  return { archivePath: packed.archivePath, archiveBuffer }
}

describe('@agentweave/install archives and GitHub Releases distribution', () => {
  it('installs directly from a local .tar.gz archive and preserves executable permissions', async () => {
    const dir = await makeTempDir()
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    await mkdir(join(home, '.gemini/config'), { recursive: true })

    const { archivePath } = await buildSampleArchiveBuffer(dir)

    const result = await runInstallerCli({
      argv: [archivePath, '-t', 'cursor,antigravity', '--yes'],
      home,
      interactive: false,
    })

    expect(result?.plugins).toEqual(['demo-kit'])
    expect(result?.results.map((r) => r.targetId)).toEqual([
      'cursor',
      'antigravity',
    ])
    const installedScript = join(
      home,
      '.cursor/plugins/local/demo-kit/skills/review/scripts/check-tool',
    )
    expect(await readFile(installedScript, 'utf8')).toBe('#!/bin/sh\necho ok\n')
    if (process.platform !== 'win32') {
      expect((await stat(installedScript)).mode & 0o111).not.toBe(0)
    }
  })

  it('installs from a direct remote .tar.gz HTTPS URL', async () => {
    const dir = await makeTempDir()
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    const { archiveBuffer } = await buildSampleArchiveBuffer(dir)

    const requestedUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      requestedUrls.push(url)
      return new Response(new Uint8Array(archiveBuffer), { status: 200 })
    }

    const result = await runInstallerCli({
      argv: [
        'https://cdn.example.test/releases/v1.0.0/agentweave-dist.tar.gz',
        '-t',
        'cursor',
        '--yes',
      ],
      home,
      interactive: false,
      fetchImpl: mockFetch,
    })

    expect(requestedUrls).toEqual([
      'https://cdn.example.test/releases/v1.0.0/agentweave-dist.tar.gz',
    ])
    expect(result?.results.map((r) => r.targetId)).toEqual(['cursor'])
  })

  it('auto-detects GitHub Release direct URL for bare owner/repo without calling GitHub API', async () => {
    const dir = await makeTempDir()
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    const { archiveBuffer } = await buildSampleArchiveBuffer(dir)

    const requestedUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      requestedUrls.push(url)
      if (
        url ===
        `https://github.com/acme/kit/releases/latest/download/${RELEASE_BUNDLE_FILE}`
      ) {
        return new Response(new Uint8Array(archiveBuffer), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    const result = await runInstallerCli({
      argv: ['acme/kit', '-t', 'cursor', '--yes'],
      home,
      interactive: false,
      fetchImpl: mockFetch,
    })

    expect(result?.plugins).toEqual(['demo-kit'])
    expect(requestedUrls).toEqual([
      `https://github.com/acme/kit/releases/latest/download/${RELEASE_BUNDLE_FILE}`,
    ])
  })

  it('supports explicit --release --ref <tag> and API asset discovery for *.agentweave.tar.gz', async () => {
    const dir = await makeTempDir()
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    const { archiveBuffer } = await buildSampleArchiveBuffer(dir)

    // Case 1: explicit --release --ref v2.0.0 hits direct tag download URL
    const directTagCalls: string[] = []
    await runInstallerCli({
      argv: [
        'acme/kit',
        '--release',
        '--ref',
        'v2.0.0',
        '-t',
        'cursor',
        '--yes',
      ],
      home,
      interactive: false,
      fetchImpl: async (input) => {
        const url = String(input)
        directTagCalls.push(url)
        if (
          url ===
          `https://github.com/acme/kit/releases/download/v2.0.0/${RELEASE_BUNDLE_FILE}`
        ) {
          return new Response(new Uint8Array(archiveBuffer), { status: 200 })
        }
        return new Response('not found', { status: 404 })
      },
    })
    expect(directTagCalls).toEqual([
      `https://github.com/acme/kit/releases/download/v2.0.0/${RELEASE_BUNDLE_FILE}`,
    ])

    // Case 2: default filename 404 -> falls back to API, filters out unrelated binaries, installs single *.agentweave.tar.gz
    const customDownloadUrl =
      'https://github.com/acme/kit/releases/download/v2.0.0/demo-kit.agentweave.tar.gz'
    const apiFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === 'https://api.github.com/repos/acme/kit/releases/latest') {
        return new Response(
          JSON.stringify({
            tag_name: 'v2.0.0',
            assets: [
              {
                name: 'line-audit-windows-amd64.exe',
                browser_download_url: 'https://example.test/bin.exe',
              },
              {
                name: 'checksums.txt',
                browser_download_url: 'https://example.test/checksums.txt',
              },
              {
                name: 'demo-kit.agentweave.tar.gz',
                browser_download_url: customDownloadUrl,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url === customDownloadUrl) {
        return new Response(new Uint8Array(archiveBuffer), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    const result = await runInstallerCli({
      argv: ['acme/kit', '--release', '-t', 'cursor', '--yes'],
      home,
      interactive: false,
      fetchImpl: apiFetch,
    })
    expect(result?.plugins).toEqual(['demo-kit'])
  })

  it('handles multi-asset releases, missing assets, and API rate limits clearly', async () => {
    const dir = await makeTempDir()
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    const { archiveBuffer } = await buildSampleArchiveBuffer(dir)

    const multiAssetFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === 'https://api.github.com/repos/acme/multi/releases/latest') {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.0.0',
            assets: [
              {
                name: 'kit-a.agentweave.tar.gz',
                browser_download_url: 'https://cdn.example.test/kit-a.tar.gz',
              },
              {
                name: 'kit-b.agentweave.tar.gz',
                browser_download_url: 'https://cdn.example.test/kit-b.tar.gz',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (
        url ===
          'https://github.com/acme/multi/releases/latest/download/kit-b.agentweave.tar.gz' ||
        url === 'https://cdn.example.test/kit-b.tar.gz'
      ) {
        return new Response(new Uint8Array(archiveBuffer), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    // Non-interactive with multiple assets -> clear error mentioning --asset
    await expect(
      runInstallerCli({
        argv: ['acme/multi', '--release', '-t', 'cursor', '--yes'],
        home,
        interactive: false,
        fetchImpl: multiAssetFetch,
      }),
    ).rejects.toThrow('--asset')

    // Explicit --asset selects directly without API
    const selected = await runInstallerCli({
      argv: [
        'acme/multi',
        '--release',
        '--asset',
        'kit-b.agentweave.tar.gz',
        '-t',
        'cursor',
        '--yes',
      ],
      home,
      interactive: false,
      fetchImpl: multiAssetFetch,
    })
    expect(selected?.plugins).toEqual(['demo-kit'])

    // Interactive mode lets user pick asset by number
    const interactiveRes = await runInstallerCli({
      argv: ['acme/multi', '--release', '-t', 'cursor', '--yes'],
      home,
      interactive: true,
      prompt: async () => '2',
      log: () => {},
      fetchImpl: multiAssetFetch,
    })
    expect(interactiveRes?.plugins).toEqual(['demo-kit'])

    // Rate limit (403) reports clear guidance
    await expect(
      runInstallerCli({
        argv: ['acme/limited', '--release', '-t', 'cursor', '--yes'],
        home,
        interactive: false,
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.includes('api.github.com')) {
            return new Response('rate limited', { status: 403 })
          }
          return new Response('not found', { status: 404 })
        },
      }),
    ).rejects.toThrow('GITHUB_TOKEN')
  })

  it('installs from a dedicated Git branch via --ref without touching Releases', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'branch-repo')
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    await mkdir(repo, { recursive: true })

    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    }
    await exec('git', ['init', '-b', 'main'], { cwd: repo, env: gitEnv })
    await writeFile(join(repo, 'README.md'), '# main has no dist\n')
    await exec('git', ['add', '.'], { cwd: repo, env: gitEnv })
    await exec('git', ['commit', '-m', 'clean main'], {
      cwd: repo,
      env: gitEnv,
    })

    // Create orphan `dist` branch containing only built outputs
    await exec('git', ['checkout', '--orphan', 'dist'], {
      cwd: repo,
      env: gitEnv,
    })
    await exec('git', ['rm', '-rf', '.'], { cwd: repo, env: gitEnv })
    await createAndBuildPluginRepo(repo)
    await exec('git', ['add', '.'], { cwd: repo, env: gitEnv })
    await exec('git', ['commit', '-m', 'built dist'], {
      cwd: repo,
      env: gitEnv,
    })
    await exec('git', ['checkout', 'main'], { cwd: repo, env: gitEnv })

    const result = await runInstallerCli({
      argv: [
        pathToFileURL(repo).href,
        '--ref',
        'dist',
        '-t',
        'cursor',
        '--yes',
      ],
      home,
      interactive: false,
    })
    expect(result?.plugins).toEqual(['demo-kit'])
    expect(result?.results.map((r) => r.targetId)).toEqual(['cursor'])
  })

  it('auto-probe returns null cleanly on 404 or network error without calling GitHub API', async () => {
    const calledUrls: string[] = []
    const res404 = await acquireGitHubReleaseSource({
      owner: 'acme',
      repo: 'no-release',
      explicit: false,
      fetchImpl: async (input) => {
        calledUrls.push(String(input))
        return new Response('not found', { status: 404 })
      },
    })
    expect(res404).toBeNull()
    expect(calledUrls).toHaveLength(1)
    expect(calledUrls[0]).not.toContain('api.github.com')

    const resOffline = await acquireGitHubReleaseSource({
      owner: 'acme',
      repo: 'offline',
      explicit: false,
      retryDelaysMs: [0, 0],
      fetchImpl: async () => {
        throw new Error('network unreachable')
      },
    })
    expect(resOffline).toBeNull()
  })

  it('retries transient network/5xx errors on auto-probe and recovers without falling back, while never retrying 404', async () => {
    const dir = await makeTempDir()
    const { archiveBuffer } = await buildSampleArchiveBuffer(dir)

    let attempts = 0
    const recovered = await acquireGitHubReleaseSource({
      owner: 'acme',
      repo: 'flaky-kit',
      explicit: false,
      retryDelaysMs: [0, 0],
      fetchImpl: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('ECONNRESET')
        if (attempts === 2) {
          return new Response('bad gateway', { status: 502 })
        }
        return new Response(new Uint8Array(archiveBuffer), { status: 200 })
      },
    })
    expect(attempts).toBe(3)
    expect(recovered).not.toBeNull()
    try {
      expect(recovered?.sourceKind).toBe('release')
    } finally {
      await recovered!.cleanup()
    }

    let missRecord: { kind: string; detail: string } | undefined
    let notFoundCalls = 0
    const res404 = await acquireGitHubReleaseSource({
      owner: 'acme',
      repo: 'missing-release',
      explicit: false,
      retryDelaysMs: [0, 0],
      onAutoProbeMissed: (miss) => {
        missRecord = miss
      },
      fetchImpl: async () => {
        notFoundCalls += 1
        return new Response('not found', { status: 404 })
      },
    })
    expect(res404).toBeNull()
    expect(notFoundCalls).toBe(1)
    expect(missRecord).toMatchObject({ kind: 'not-found', detail: 'HTTP 404' })

    // TimeoutError does not burn extra retries
    let timeoutCalls = 0
    const resTimeout = await acquireGitHubReleaseSource({
      owner: 'acme',
      repo: 'slow-release',
      explicit: false,
      retryDelaysMs: [0, 0],
      fetchImpl: async () => {
        timeoutCalls += 1
        const err = new Error('The operation timed out')
        err.name = 'TimeoutError'
        throw err
      },
    })
    expect(resTimeout).toBeNull()
    expect(timeoutCalls).toBe(1)
  })

  it('surfaces real Release network failure on source-only fallback and recovers custom *.agentweave.tar.gz via API on 404', async () => {
    const dir = await makeTempDir()
    const sourceOnlyDir = join(dir, 'source-only')
    await mkdir(join(sourceOnlyDir, 'agentweave'), { recursive: true })
    await writeFile(
      join(sourceOnlyDir, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'demo-kit' }),
    )

    // 1. Network error during auto-probe -> surfaces real error without calling GitHub API
    let apiCalledOnNetErr = false
    await expect(
      loadOrRecoverBuildArtifacts({
        acquired: {
          root: sourceOnlyDir,
          remote: true,
          sourceKind: 'git',
          displaySource: 'https://github.com/acme/demo-kit.git',
          autoReleaseMiss: {
            kind: 'error',
            detail: 'fetch failed',
            url: 'https://github.com/acme/demo-kit/releases/latest/download/agentweave-dist.tar.gz',
            owner: 'acme',
            repo: 'demo-kit',
          },
          cleanup: async () => {},
        },
        fetchImpl: async () => {
          apiCalledOnNetErr = true
          return new Response('should not be called', { status: 500 })
        },
      }),
    ).rejects.toThrow(
      /自动拉取 GitHub Release 归档失败（fetch failed）.*--release/,
    )
    expect(apiCalledOnNetErr).toBe(false)

    // 2. Direct URL 404 + source-only default branch -> last-resort API fallback finds custom *.agentweave.tar.gz
    const { archiveBuffer } = await buildSampleArchiveBuffer(dir)
    let cleanedUpOldGitDir = false
    const recovered = await loadOrRecoverBuildArtifacts({
      acquired: {
        root: sourceOnlyDir,
        remote: true,
        sourceKind: 'git',
        displaySource: 'https://github.com/acme/custom-kit.git',
        autoReleaseMiss: {
          kind: 'not-found',
          detail: 'HTTP 404',
          url: 'https://github.com/acme/custom-kit/releases/latest/download/agentweave-dist.tar.gz',
          owner: 'acme',
          repo: 'custom-kit',
        },
        cleanup: async () => {
          cleanedUpOldGitDir = true
        },
      },
      retryDelaysMs: [0, 0],
      fetchImpl: async (input) => {
        const url = String(input)
        if (
          url === 'https://api.github.com/repos/acme/custom-kit/releases/latest'
        ) {
          return new Response(
            JSON.stringify({
              tag_name: 'v1.2.0',
              assets: [
                {
                  name: 'custom-kit.agentweave.tar.gz',
                  browser_download_url:
                    'https://cdn.example.test/custom-kit.agentweave.tar.gz',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (url === 'https://cdn.example.test/custom-kit.agentweave.tar.gz') {
          return new Response(new Uint8Array(archiveBuffer), { status: 200 })
        }
        return new Response('not found', { status: 404 })
      },
    })
    try {
      expect(cleanedUpOldGitDir).toBe(true)
      expect(recovered.acquired.sourceKind).toBe('release')
      expect(recovered.artifacts.manifest.pluginName).toBe('demo-kit')
    } finally {
      await recovered.acquired.cleanup()
    }

    // 3. Direct URL 404 + source-only default branch + no Release in API -> clear combined error
    await expect(
      loadOrRecoverBuildArtifacts({
        acquired: {
          root: sourceOnlyDir,
          remote: true,
          sourceKind: 'git',
          displaySource: 'https://github.com/acme/no-rel-kit.git',
          autoReleaseMiss: {
            kind: 'not-found',
            detail: 'HTTP 404',
            url: 'https://github.com/acme/no-rel-kit/releases/latest/download/agentweave-dist.tar.gz',
            owner: 'acme',
            repo: 'no-rel-kit',
          },
          cleanup: async () => {},
        },
        retryDelaysMs: [0, 0],
        fetchImpl: async () => new Response('not found', { status: 404 }),
      }),
    ).rejects.toThrow(/仓库默认分支未提交预构建产物.*GitHub Release 归档/)
  })

  it('rejects malicious tar.gz archives containing path traversal, absolute paths, or symlinks', async () => {
    const dir = await makeTempDir()
    const endBlocks = Buffer.alloc(1024, 0)

    const traversalTar = await gzipAsync(
      Buffer.concat([
        makeRawTarHeader({ name: '../outside.txt', typeflag: '0', size: 0 }),
        endBlocks,
      ]),
    )
    await expect(
      extractTarGzBuffer(traversalTar, join(dir, 'out-1')),
    ).rejects.toThrow('路径穿越')

    const absoluteTar = await gzipAsync(
      Buffer.concat([
        makeRawTarHeader({ name: '/etc/evil.txt', typeflag: '0', size: 0 }),
        endBlocks,
      ]),
    )
    await expect(
      extractTarGzBuffer(absoluteTar, join(dir, 'out-2')),
    ).rejects.toThrow('不安全的路径')

    const symlinkTar = await gzipAsync(
      Buffer.concat([
        makeRawTarHeader({
          name: 'evil-link',
          typeflag: '2',
          linkname: '/etc/passwd',
        }),
        endBlocks,
      ]),
    )
    await expect(
      extractTarGzBuffer(symlinkTar, join(dir, 'out-3')),
    ).rejects.toThrow('符号链接')
  })

  it('parses GitHub repository shorthands and HTTPS URLs accurately', () => {
    expect(parseGitHubRepo('bosens-China/my-skills')).toEqual({
      owner: 'bosens-China',
      repo: 'my-skills',
    })
    expect(
      parseGitHubRepo('https://github.com/bosens-China/my-skills.git'),
    ).toEqual({
      owner: 'bosens-China',
      repo: 'my-skills',
    })
    expect(parseGitHubRepo('./local/path')).toBeNull()
    expect(parseGitHubRepo('file:///tmp/repo')).toBeNull()
  })

  it('downloads private GitHub Release assets via API asset.url with Bearer token and octet-stream Accept', async () => {
    const dir = await makeTempDir()
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    const { archiveBuffer } = await buildSampleArchiveBuffer(dir)

    const assetApiUrl =
      'https://api.github.com/repos/acme/private-kit/releases/assets/998877'
    const calls: Array<{ url: string; auth?: string; accept?: string }> = []

    const prevToken = process.env.GITHUB_TOKEN
    process.env.GITHUB_TOKEN = 'ghp_test_private_token'
    try {
      const result = await runInstallerCli({
        argv: ['acme/private-kit', '--release', '-t', 'cursor', '--yes'],
        home,
        interactive: false,
        fetchImpl: async (input, init) => {
          const url = String(input)
          const headers = new Headers(init?.headers)
          calls.push({
            url,
            auth: headers.get('authorization') ?? undefined,
            accept: headers.get('accept') ?? undefined,
          })
          if (
            url ===
            'https://api.github.com/repos/acme/private-kit/releases/latest'
          ) {
            return new Response(
              JSON.stringify({
                tag_name: 'v1.0.0',
                assets: [
                  {
                    name: RELEASE_BUNDLE_FILE,
                    url: assetApiUrl,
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
              'Bearer ghp_test_private_token',
            )
            expect(headers.get('accept')).toBe('application/octet-stream')
            return new Response(new Uint8Array(archiveBuffer), { status: 200 })
          }
          return new Response('not found', { status: 404 })
        },
      })
      expect(result?.plugins).toEqual(['demo-kit'])
      expect(calls.some((c) => c.url === assetApiUrl)).toBe(true)
    } finally {
      if (prevToken === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = prevToken
    }
  })

  it('skips .agentweave-source snapshots when extracting release archives for installation and still accepts legacy non-deduped v2 archives', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await createAndBuildPluginRepo(repo)
    const packed = await packBuildArtifacts({
      from: repo,
      outFile: join(dir, 'deduped.tar.gz'),
    })
    const legacy = await packBuildArtifacts({
      from: repo,
      outFile: join(dir, 'legacy.tar.gz'),
      dedupe: false,
    })

    const archiveBuffer = await readFile(packed.archivePath)
    const acquired = await acquireGitHubReleaseSource({
      owner: 'acme',
      repo: 'demo-kit',
      explicit: false,
      fetchImpl: async () =>
        new Response(new Uint8Array(archiveBuffer), { status: 200 }),
    })
    expect(acquired).not.toBeNull()
    try {
      await expect(
        stat(join(acquired!.root, SOURCE_SNAPSHOT_DIR)),
      ).rejects.toThrow()
      expect(
        (await stat(join(acquired!.root, 'cursor/demo-kit'))).isDirectory(),
      ).toBe(true)
    } finally {
      await acquired!.cleanup()
    }

    const home = join(dir, 'home-legacy')
    await mkdir(join(home, '.cursor'), { recursive: true })
    const legacyResult = await runInstallerCli({
      argv: [legacy.archivePath, '-t', 'cursor', '--yes'],
      home,
      interactive: false,
    })
    expect(legacyResult?.results.map((r) => r.targetId)).toEqual(['cursor'])
  })

  it('rejects malformed, tampered, traversal, and bomb deduplicated archives', async () => {
    const dir = await makeTempDir()
    const blobContent = Buffer.from('hello deduplicated world\n', 'utf8')
    const blobHash = createHash('sha256').update(blobContent).digest('hex')

    // 1. Path traversal in dedup index
    const traversalDedup = await createTarGzBuffer([
      {
        path: `${ARCHIVE_BLOBS_DIR}/${blobHash}`,
        content: blobContent,
        mode: 0o644,
      },
      {
        path: ARCHIVE_INDEX_FILE,
        content: Buffer.from(
          JSON.stringify({
            version: 1,
            entries: { '../escape.txt': { blob: blobHash } },
          }),
        ),
        mode: 0o644,
      },
    ])
    await expect(
      extractTarGzBuffer(traversalDedup, join(dir, 'dedup-traversal')),
    ).rejects.toThrow('路径穿越')

    // 2. Missing referenced blob
    const missingBlob = await createTarGzBuffer([
      {
        path: ARCHIVE_INDEX_FILE,
        content: Buffer.from(
          JSON.stringify({
            version: 1,
            entries: { 'cursor/demo/a.txt': { blob: blobHash } },
          }),
        ),
        mode: 0o644,
      },
    ])
    await expect(
      extractTarGzBuffer(missingBlob, join(dir, 'dedup-missing')),
    ).rejects.toThrow('不存在')

    // 3. Tampered blob hash mismatch
    const tamperedBlob = await createTarGzBuffer([
      {
        path: `${ARCHIVE_BLOBS_DIR}/${blobHash}`,
        content: Buffer.from('tampered bytes', 'utf8'),
        mode: 0o644,
      },
      {
        path: ARCHIVE_INDEX_FILE,
        content: Buffer.from(
          JSON.stringify({
            version: 1,
            entries: { 'cursor/demo/a.txt': { blob: blobHash } },
          }),
        ),
        mode: 0o644,
      },
    ])
    await expect(
      extractTarGzBuffer(tamperedBlob, join(dir, 'dedup-tampered')),
    ).rejects.toThrow('完整性校验失败')

    // 4. Deduplication bomb exceeding maxExpandedBytes
    const chunk = Buffer.alloc(1024, 0x61)
    const chunkHash = createHash('sha256').update(chunk).digest('hex')
    const bombEntries: Record<string, { blob: string }> = {}
    for (let i = 0; i < 20; i += 1) {
      bombEntries[`cursor/demo/f-${i}.bin`] = { blob: chunkHash }
    }
    const bombArchive = await createTarGzBuffer([
      {
        path: `${ARCHIVE_BLOBS_DIR}/${chunkHash}`,
        content: chunk,
        mode: 0o644,
      },
      {
        path: ARCHIVE_INDEX_FILE,
        content: Buffer.from(
          JSON.stringify({ version: 1, entries: bombEntries }),
        ),
        mode: 0o644,
      },
    ])
    await expect(
      parseTarGzBuffer(bombArchive, { maxExpandedBytes: 4096 }),
    ).rejects.toThrow('展开后体积超出安全上限')

    // 5. Unsupported future index version with upgrade hint
    const futureIndex = await createTarGzBuffer([
      {
        path: ARCHIVE_INDEX_FILE,
        content: Buffer.from(JSON.stringify({ version: 99, entries: {} })),
        mode: 0o644,
      },
    ])
    await expect(parseTarGzBuffer(futureIndex)).rejects.toThrow(
      'npx @agentweave/install@latest',
    )
  })
})
