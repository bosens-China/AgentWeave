import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ADAPTER_API_VERSION,
  assertAdapterApiVersion,
  buildPluginProject,
  defineAdapter,
  isCoreVersionCompatible,
} from '../index.js'
import { makeTempDir, createSamplePluginRepo } from './manifest-fixture.js'

describe('@agentweave/core standard MCP codec & v2 build manifest', () => {
  it('enforces adapter apiVersion compatibility and checks @agentweave/core semver ranges', async () => {
    expect(assertAdapterApiVersion({ id: 'legacy', name: 'Legacy' })).toBe(
      ADAPTER_API_VERSION,
    )
    expect(
      assertAdapterApiVersion({
        id: 'kimi',
        name: 'Kimi',
        apiVersion: ADAPTER_API_VERSION,
      }),
    ).toBe(1)
    expect(() =>
      assertAdapterApiVersion({
        id: 'future',
        name: 'FutureAgent',
        apiVersion: 99,
        homepage: 'https://example.test/future',
      }),
    ).toThrow(
      /适配器协议 v99.*升级 @agentweave\/core.*https:\/\/example\.test\/future/,
    )

    expect(isCoreVersionCompatible('^0.1.0', '0.1.0')).toBe(true)
    expect(isCoreVersionCompatible('^0.1.0', '0.1.5')).toBe(true)
    expect(isCoreVersionCompatible('^0.1.0', '0.2.0')).toBe(false)
    expect(isCoreVersionCompatible('>=0.1.0 <1.0.0', '0.3.2')).toBe(true)
    expect(isCoreVersionCompatible('>=0.2.0', '0.1.0')).toBe(false)
    expect(isCoreVersionCompatible('^2.0.0', '0.1.0')).toBe(false)
    expect(isCoreVersionCompatible('0.1.x || ^1.0.0', '0.1.9')).toBe(true)
    expect(isCoreVersionCompatible('workspace:*', '0.1.0')).toBe(true)
    expect(isCoreVersionCompatible('0.1', '0.1.5')).toBe(true)
    expect(isCoreVersionCompatible('0.1.0 - 0.2.0', '0.1.5')).toBe(true)
    expect(isCoreVersionCompatible('^0', '0.1.0')).toBe(true)
    expect(isCoreVersionCompatible('>=0.1.0 <0.2.0', '0.1.1-beta')).toBe(false)
    expect(isCoreVersionCompatible('>=0.1.1-beta <0.2.0', '0.1.1-beta')).toBe(
      true,
    )
    expect(isCoreVersionCompatible('unknown range', '0.1.0')).toBe(true)

    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await createSamplePluginRepo(repo)
    const incompatibleAdapter = defineAdapter({
      apiVersion: 99,
      id: 'future',
      name: 'FutureAgent',
      root: '~/.future',
    })
    await expect(
      buildPluginProject({
        from: repo,
        extraAdapters: [incompatibleAdapter],
        targets: ['future'],
      }),
    ).rejects.toThrow('适配器协议 v99')
  })

  it('preserves Antigravity v1 schema fields ($schema, license, keywords) in compiled plugin.json', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await createSamplePluginRepo(repo)
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({
        name: 'demo-kit',
        version: '1.0.0',
        description: 'Demo plugin',
        license: 'MIT',
        keywords: ['skills', 'agentweave'],
      }),
    )
    await buildPluginProject({ from: repo, targets: ['antigravity'] })
    const agyManifest = JSON.parse(
      await readFile(join(repo, 'antigravity/demo-kit/plugin.json'), 'utf8'),
    )
    expect(agyManifest.license).toBe('MIT')
    expect(agyManifest.keywords).toEqual(['skills', 'agentweave'])
  })
})
