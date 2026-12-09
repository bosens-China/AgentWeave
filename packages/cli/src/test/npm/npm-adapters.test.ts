import { describe, expect, test, vi } from 'vitest'
import {
  classifyNpmAdapterPackage,
  isValidNpmAdapterPackageName,
  searchNpmAdapters,
} from '../../adapters/external/npm-adapters.js'

describe('npm 平台扩展命名区分、排序与分页', () => {
  test('正确区分 @agentweave 官方包、固定前缀外部包与非法包名', () => {
    expect(classifyNpmAdapterPackage('@agentweave/adapter-opencode')).toBe(
      'official',
    )
    expect(classifyNpmAdapterPackage('@agentweave/adapter-pi')).toBe('official')
    expect(classifyNpmAdapterPackage('agentweave-adapter-windsurf')).toBe(
      'community',
    )
    expect(classifyNpmAdapterPackage('@agentweave/core')).toBeNull()
    expect(classifyNpmAdapterPackage('@other/agentweave-adapter-pi')).toBeNull()
    expect(classifyNpmAdapterPackage('random-package')).toBeNull()

    expect(isValidNpmAdapterPackageName('@agentweave/adapter-opencode')).toBe(
      true,
    )
    expect(isValidNpmAdapterPackageName('agentweave-adapter-pi')).toBe(true)
    expect(isValidNpmAdapterPackageName('@agentweave/protocol')).toBe(false)
  })

  test('默认按下载量排序并同时聚合官方与外部包，支持分页 hasMore/nextFrom', async () => {
    const calls: string[] = []
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      calls.push(url)
      if (url.includes('scope%3Aagentweave')) {
        return new Response(
          JSON.stringify({
            total: 2,
            objects: [
              {
                package: {
                  name: '@agentweave/core',
                  version: '1.0.0',
                  description: 'should be filtered out',
                },
                downloads: { weekly: 99999 },
              },
              {
                package: {
                  name: '@agentweave/adapter-opencode',
                  version: '0.2.0',
                  description: 'Official OpenCode adapter',
                  date: '2026-12-01T00:00:00.000Z',
                  publisher: { username: 'agentweave' },
                },
                downloads: { weekly: 1200, monthly: 4800 },
                score: { detail: { popularity: 0.7 } },
              },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          total: 5,
          objects: [
            {
              package: {
                name: 'agentweave-adapter-pi',
                version: '0.1.5',
                description: 'Community Pi adapter',
                date: '2026-12-05T00:00:00.000Z',
                author: { name: 'alice' },
              },
              downloads: { weekly: 3500, monthly: 12000 },
              score: { detail: { popularity: 0.9 } },
            },
            {
              package: {
                name: 'agentweave-adapter-zed',
                version: '0.1.0',
                description: 'Community Zed adapter',
                date: '2026-11-20T00:00:00.000Z',
              },
              downloads: { weekly: 400, monthly: 1500 },
              score: { detail: { popularity: 0.4 } },
            },
          ],
        }),
        { status: 200 },
      )
    })

    const result = await searchNpmAdapters({
      source: 'all',
      sort: 'downloads',
      from: 0,
      size: 2,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(calls).toHaveLength(2)
    expect(calls.every((u) => u.includes('popularity=1.0'))).toBe(true)
    expect(calls.every((u) => u.includes('size=2&from=0'))).toBe(true)

    expect(
      result.items.map((i) => [i.name, i.source, i.downloadsWeekly]),
    ).toEqual([
      ['agentweave-adapter-pi', 'community', 3500],
      ['@agentweave/adapter-opencode', 'official', 1200],
      ['agentweave-adapter-zed', 'community', 400],
    ])
    expect(result.hasMore).toBe(true)
    expect(result.nextFrom).toBe(2)
  })
})
