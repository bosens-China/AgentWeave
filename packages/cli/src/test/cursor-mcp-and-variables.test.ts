import { describe, expect, it } from 'vitest'
import { encodeJson } from '@agentweave/core'
import {
  decodeServer,
  encodeServer,
  normalizeMcpConfig,
} from '../adapters/mcp/mcp-format.js'
import { pluginFromFiles } from '../central/plugin/plugin.js'

describe('Cursor MCP compatibility and MCP variables passthrough', () => {
  it('reads Cursor plugins using mcp.json, .mcp.json, or both (mcp.json preferred)', () => {
    const withNewMcp = pluginFromFiles({
      '.cursor-plugin/plugin.json': encodeJson({ name: 'cursor-new' }),
      'mcp.json': encodeJson({
        mcpServers: {
          docs: { url: 'https://example.com/mcp' },
        },
      }),
    })
    expect(withNewMcp?.format).toBe('cursor')
    expect(withNewMcp?.components).toEqual([
      expect.objectContaining({
        kind: 'mcp',
        id: 'docs',
        config: expect.objectContaining({ url: 'https://example.com/mcp' }),
      }),
    ])

    const withLegacyMcp = pluginFromFiles({
      '.cursor-plugin/plugin.json': encodeJson({ name: 'cursor-old' }),
      '.mcp.json': encodeJson({
        mcpServers: {
          legacy: { command: 'npx', args: ['-y', 'demo-mcp'] },
        },
      }),
    })
    expect(withLegacyMcp?.format).toBe('cursor')
    expect(withLegacyMcp?.components).toEqual([
      expect.objectContaining({
        kind: 'mcp',
        id: 'legacy',
        config: expect.objectContaining({ command: 'npx' }),
      }),
    ])

    const withBoth = pluginFromFiles({
      '.cursor-plugin/plugin.json': encodeJson({ name: 'cursor-both' }),
      '.mcp.json': encodeJson({
        mcpServers: {
          shared: { url: 'https://old.example.com/mcp' },
          onlyOld: { command: 'node', args: ['old.js'] },
        },
      }),
      'mcp.json': encodeJson({
        mcpServers: {
          shared: { url: 'https://new.example.com/mcp' },
          onlyNew: { command: 'node', args: ['new.js'] },
        },
      }),
    })
    const byId = new Map(withBoth?.components?.map((c) => [c.id, c]))
    expect(byId.get('shared')?.config?.url).toBe('https://new.example.com/mcp')
    expect(byId.get('onlyOld')?.config?.command).toBe('node')
    expect(byId.get('onlyNew')?.config?.command).toBe('node')
  })

  it('preserves and passes through MCP variables field across decode, normalize, and encode', () => {
    const variables = {
      API_TOKEN: {
        description: 'Bearer token for remote API',
        required: true,
        secret: true,
      },
    }
    const decoded = decodeServer(
      {
        serverUrl: 'https://api.example.com/mcp',
        variables,
      },
      {
        id: 'antigravity',
        name: 'Antigravity',
        mcp: { variant: 'antigravity' },
      },
    )
    expect(decoded.variables).toEqual(variables)
    expect(decoded.options).toBeUndefined()

    const normalized = normalizeMcpConfig(decoded)
    expect(normalized.variables).toEqual(variables)

    const warnings: string[] = []
    const encodedAntigravity = encodeServer(
      { kind: 'mcp', id: 'api', name: 'api', config: decoded },
      {
        id: 'antigravity',
        name: 'Antigravity',
        mcp: { variant: 'antigravity' },
      },
      {},
      warnings,
    )
    expect(encodedAntigravity.variables).toEqual(variables)
    expect(encodedAntigravity.serverUrl).toBe('https://api.example.com/mcp')
    expect(warnings).toEqual([])

    const encodedStandard = encodeServer(
      { kind: 'mcp', id: 'api', name: 'api', config: decoded },
      { id: 'cursor', name: 'Cursor', mcp: { variant: 'cursor' } },
      {},
      warnings,
    )
    expect(encodedStandard.variables).toEqual(variables)
    expect(warnings).toEqual([])
  })
})
