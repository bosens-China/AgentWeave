import { expect, test } from 'vitest'
import type { Resource } from '@agentweave/protocol'
import { decodeServer, encodeServer } from '../mcp/mcp-format.js'
import { compared, sameContent } from '../../central/resource.js'

const variants = [
  'codex',
  'claude',
  'pi',
  'opencode',
  'opencode-v2',
  'standard',
  'antigravity',
  'cline',
  'windsurf',
  'qwen',
  'kiro',
  'copilot',
  'kimi',
]

test.each(variants)(
  'round-trips standard MCP connections through %s native format',
  (variant) => {
    const target = { id: variant, name: variant, mcp: { variant } }
    const local: Resource = {
      kind: 'mcp',
      id: 'local',
      name: 'local',
      config: { command: 'node', args: ['server.js'] },
    }
    const remote: Resource = {
      kind: 'mcp',
      id: 'remote',
      name: 'remote',
      config: { url: 'https://example.test/mcp' },
    }
    expect(decodeServer(encodeServer(local, target), target)).toEqual(
      local.config,
    )
    expect(decodeServer(encodeServer(remote, target), target)).toEqual(
      remote.config,
    )
  },
)

test('compares declared environment forwarding across native MCP formats', () => {
  const codex = { id: 'codex', name: 'Codex', mcp: { variant: 'codex' } }
  const cursor = { id: 'cursor', name: 'Cursor', mcp: { variant: 'standard' } }
  const resource = (config: Record<string, unknown>): Resource => ({
    kind: 'mcp',
    name: 'memory',
    id: 'memory',
    config,
  })
  const forwarded = resource(
    decodeServer({ command: 'node', env_vars: ['TOKEN', 'DEBUG'] }, codex),
  )
  const equivalent = resource(
    decodeServer(
      {
        type: 'stdio',
        command: 'node',
        env: { DEBUG: '${env:DEBUG}', TOKEN: '${TOKEN}' },
      },
      cursor,
    ),
  )
  const withoutForwarding = resource(decodeServer({ command: 'node' }, cursor))
  expect(sameContent(forwarded, equivalent)).toBe(true)
  expect(encodeServer(equivalent, codex)).toEqual({
    command: 'node',
    env_vars: ['DEBUG', 'TOKEN'],
  })
  expect(sameContent(forwarded, withoutForwarding)).toBe(false)
  const { candidates } = compared(
    [equivalent, withoutForwarding].map((item, index) => ({
      id: String(index),
      targetId: 'cursor',
      resource: item,
    })),
    [forwarded],
  )
  expect(candidates.map(({ status }) => status)).toEqual(['same', 'conflict'])
  expect(candidates[1].mcpComparison?.repositoryDifferences).toEqual([
    'envVars',
  ])
})

test('compares equivalent HTTP authentication and header references', () => {
  const codex = { id: 'codex', name: 'Codex', mcp: { variant: 'codex' } }
  const cursor = { id: 'cursor', name: 'Cursor', mcp: { variant: 'standard' } }
  const url = 'https://example.test/mcp'
  const base = { kind: 'mcp' as const, id: 'remote', name: 'remote' }
  const native = {
    url,
    bearer_token_env_var: 'TOKEN',
    env_http_headers: { 'X-Team': 'TEAM' },
  }
  const codexResource = { ...base, config: decodeServer(native, codex) }
  const resource = {
    ...base,
    config: decodeServer(
      {
        type: 'streamable-http',
        url,
        headers: { Authorization: 'Bearer ${TOKEN}', 'X-Team': '${env:TEAM}' },
      },
      cursor,
    ),
  }
  expect(sameContent(codexResource, resource)).toBe(true)
  expect(encodeServer(resource, codex)).toEqual(native)
  expect(
    sameContent(codexResource, {
      ...resource,
      config: { ...resource.config, type: 'sse' },
    }),
  ).toBe(false)
})

const targetFor = (variant: string) => ({
  id: variant,
  name: variant,
  mcp: { variant },
})
const remoteResource = (config: Record<string, unknown>): Resource => ({
  kind: 'mcp',
  id: 'sample',
  name: 'sample',
  config,
})

test('writes native Cursor variable references to every supported field', () => {
  const cursor = targetFor('cursor')
  expect(
    encodeServer(
      remoteResource({
        command: '${BIN}',
        args: ['${ARG}'],
        env: { COPY: '${OTHER}' },
        envVars: ['PASS'],
      }),
      cursor,
    ),
  ).toEqual({
    command: '${env:BIN}',
    args: ['${env:ARG}'],
    env: { COPY: '${env:OTHER}', PASS: '${env:PASS}' },
  })
  expect(
    encodeServer(
      remoteResource({
        url: 'https://${HOST}/mcp',
        bearerTokenEnvVar: 'TOKEN',
        envHeaders: { 'X-Team': 'TEAM' },
      }),
      cursor,
    ),
  ).toEqual({
    url: 'https://${env:HOST}/mcp',
    headers: { Authorization: 'Bearer ${env:TOKEN}', 'X-Team': '${env:TEAM}' },
  })
})

test('reads and writes Kimi native SSE, disable flag and token name', () => {
  const kimi = targetFor('kimi')
  const config = {
    url: 'https://example.test/sse',
    type: 'sse',
    enabled: false,
    bearerTokenEnvVar: 'SAMPLE_TOKEN',
  }
  const native = {
    url: config.url,
    transport: 'sse',
    enabled: false,
    bearerTokenEnvVar: 'SAMPLE_TOKEN',
  }
  expect(encodeServer(remoteResource(config), kimi)).toEqual(native)
  expect(decodeServer(native, kimi)).toEqual(config)
  expect(
    encodeServer(remoteResource({ url: config.url }), kimi, native),
  ).toEqual({ url: config.url })
})

test('preserves Antigravity disable and Copilot SSE', () => {
  const url = 'https://example.test/mcp'
  expect(
    encodeServer(
      remoteResource({ enabled: false, url }),
      targetFor('antigravity'),
    ),
  ).toEqual({ disabled: true, serverUrl: url })
  expect(
    encodeServer(remoteResource({ type: 'sse', url }), targetFor('copilot')),
  ).toEqual({ type: 'sse', url, tools: ['*'] })
})

test('identifies the field with an unsupported reference and distinguishes missing runtime variables', () => {
  const url = 'https://example.test/mcp'
  const warnings: string[] = []
  expect(() =>
    encodeServer(
      remoteResource({
        url,
        headers: { 'X-Sample': 'prefix-${AGENTWEAVE_TEST_UNUSED_5938}' },
      }),
      targetFor('kimi'),
    ),
  ).toThrow('headers.X-Sample')
  expect(
    encodeServer(
      remoteResource({ url, bearerTokenEnvVar: 'AGENTWEAVE_TEST_UNUSED_5938' }),
      targetFor('kimi'),
      {},
      warnings,
    ),
  ).toHaveProperty('bearerTokenEnvVar', 'AGENTWEAVE_TEST_UNUSED_5938')
  expect(warnings.join('')).toContain('尚未测试连接')
})

test('names skipped source options without showing their values', () => {
  const warnings: string[] = []
  encodeServer(
    remoteResource({
      command: 'node',
      options: { 'kimi-code': { disabledTools: ['private-tool-name'] } },
    }),
    targetFor('copilot'),
    {},
    warnings,
  )
  expect(warnings.join(' ')).toContain('options.kimi-code.disabledTools')
  expect(warnings.join(' ')).not.toContain('private-tool-name')
})

test('reads SSE saved in the platform options of an older Kimi import', () => {
  const url = 'https://example.test/sse'
  const legacy = remoteResource({
    url,
    options: { 'kimi-code': { transport: 'sse', enabledTools: ['read'] } },
  })
  expect(
    encodeServer(legacy, {
      id: 'kimi-code',
      name: 'Kimi',
      mcp: { variant: 'kimi' },
    }),
  ).toEqual({ url, transport: 'sse', enabledTools: ['read'] })
  expect(encodeServer(legacy, targetFor('copilot'))).toMatchObject({
    url,
    type: 'sse',
  })
  expect(
    sameContent(
      legacy,
      remoteResource({
        url,
        type: 'sse',
        options: { 'kimi-code': { enabledTools: ['read'] } },
      }),
    ),
  ).toBe(true)
})

test('reports disable and variable limitations together for a target format without either capability', () => {
  const resource = remoteResource({
    enabled: false,
    command: '${BIN}',
    args: ['${ARG}'],
    envVars: ['FORWARD'],
  })
  expect(() => encodeServer(resource, targetFor('unknown'))).toThrow(
    /enabled.*args\[0\].*envVars\.FORWARD.*command/u,
  )
})
