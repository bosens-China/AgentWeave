import { expect, test } from 'vitest'
import type { Resource } from '@agentweave/protocol'
import { decodeServer, encodeServer } from '../mcp/mcp-format.js'
import { compared, sameContent } from '../../central/resource.js'
import { inboundCandidates } from '../../service/helpers.js'
import { mergeScanSections } from '../scan-merge.js'
import { resolveTargets } from '../targets.js'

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

test('writes native Cursor variable references to supported fields and omits stdio envVars passthrough', () => {
  const cursor = targetFor('cursor')
  expect(
    encodeServer(
      remoteResource({
        command: '${BIN}',
        args: ['${ARG}'],
        env: { COPY: '${OTHER}' },
        envVars: ['PASS', 'OPTIONAL_DIR'],
      }),
      cursor,
    ),
  ).toEqual({
    command: '${env:BIN}',
    args: ['${env:ARG}'],
    env: { COPY: '${env:OTHER}' },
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

test('preserves Antigravity disable, env variable passthrough, and Copilot SSE', () => {
  const url = 'https://example.test/mcp'
  const antigravity = targetFor('antigravity')
  expect(
    encodeServer(remoteResource({ enabled: false, url }), antigravity),
  ).toEqual({ disabled: true, serverUrl: url })
  expect(
    encodeServer(
      remoteResource({
        url: 'https://${HOST}/mcp',
        headers: { 'X-Custom': '${CUSTOM_KEY}' },
        envHeaders: { 'X-Team': 'TEAM_ID' },
        bearerTokenEnvVar: 'API_TOKEN',
      }),
      antigravity,
    ),
  ).toEqual({
    serverUrl: 'https://${HOST}/mcp',
    headers: {
      'X-Custom': '${CUSTOM_KEY}',
      'X-Team': '${TEAM_ID}',
      Authorization: 'Bearer ${API_TOKEN}',
    },
  })
  const stdioWithEnv = remoteResource({
    command: 'node',
    args: ['${ENTRY}'],
    env: { TOKEN: '${API_TOKEN}', PLUGIN_DATA: '${PLUGIN_DATA}' },
    envVars: ['PASS_VAR'],
  })
  const encodedStdio = encodeServer(stdioWithEnv, antigravity, {}, [], {
    rootVariable: '${PLUGIN_ROOT}',
    dataVariable: '${PLUGIN_DATA}',
  })
  expect(encodedStdio).toEqual({
    command: 'node',
    args: ['${ENTRY}'],
    env: { TOKEN: '${API_TOKEN}', PLUGIN_DATA: '${PLUGIN_DATA}' },
  })
  expect(
    sameContent(
      remoteResource({
        command: 'node',
        args: ['${ENTRY}'],
        env: { TOKEN: '${API_TOKEN}', PLUGIN_DATA: '${PLUGIN_DATA}' },
      }),
      remoteResource(decodeServer(encodedStdio, antigravity)),
    ),
  ).toBe(true)
  expect(
    encodeServer(remoteResource({ type: 'sse', url }), targetFor('copilot')),
  ).toEqual({ type: 'sse', url, tools: ['*'] })
})

test('preserves portable MCP platform options without dropping or double-nesting them', () => {
  const raw = {
    url: 'https://mcp.cloud.example/v1',
    options: {
      antigravity: { timeoutSeconds: 45, oauth: { clientId: 'agy-client' } },
      cursor: { customFlag: true },
      empty: {},
    },
  }
  const decodedEmptyTarget = decodeServer(raw, {
    id: '',
    name: 'MCP',
    mcp: { variant: 'portable' },
  })
  expect(decodedEmptyTarget).toEqual({
    url: 'https://mcp.cloud.example/v1',
    options: {
      antigravity: { timeoutSeconds: 45, oauth: { clientId: 'agy-client' } },
      cursor: { customFlag: true },
    },
  })

  const decodedNamedPortable = decodeServer(
    { ...raw, extraField: 'kept' },
    { id: 'portable', name: 'MCP', mcp: { variant: 'portable' } },
  )
  expect(decodedNamedPortable).toEqual({
    url: 'https://mcp.cloud.example/v1',
    options: {
      antigravity: { timeoutSeconds: 45, oauth: { clientId: 'agy-client' } },
      cursor: { customFlag: true },
      portable: { extraField: 'kept' },
    },
  })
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
    env: { COPY: '${FORWARD}' },
    envVars: ['OPTIONAL_ONLY'],
  })
  expect(() => encodeServer(resource, targetFor('unknown'))).toThrow(
    /enabled.*args\[0\].*env\.COPY.*command/u,
  )
})

test('omits optional envVars passthrough across non-Codex stdio targets and rejects invalid server names for Pi', () => {
  const fromCodex: Resource = {
    kind: 'mcp',
    id: 'codebase-memory-mcp',
    name: 'codebase-memory-mcp',
    config: {
      command: '/usr/local/bin/codebase-memory-mcp',
      envVars: ['CBM_CACHE_DIR', 'CBM_RUNTIME_DIR'],
    },
  }
  expect(encodeServer(fromCodex, targetFor('codex'))).toEqual({
    command: '/usr/local/bin/codebase-memory-mcp',
    env_vars: ['CBM_CACHE_DIR', 'CBM_RUNTIME_DIR'],
  })
  expect(encodeServer(fromCodex, targetFor('cursor'))).toEqual({
    command: '/usr/local/bin/codebase-memory-mcp',
  })
  expect(encodeServer(fromCodex, targetFor('antigravity'))).toEqual({
    command: '/usr/local/bin/codebase-memory-mcp',
  })
  expect(encodeServer(fromCodex, targetFor('claude'))).toEqual({
    type: 'stdio',
    command: '/usr/local/bin/codebase-memory-mcp',
  })
  expect(encodeServer(fromCodex, targetFor('pi'))).toEqual({
    type: 'stdio',
    command: '/usr/local/bin/codebase-memory-mcp',
  })
  expect(encodeServer(fromCodex, targetFor('opencode'))).toEqual({
    type: 'local',
    command: ['/usr/local/bin/codebase-memory-mcp'],
  })

  const withExplicitEnv: Resource = {
    kind: 'mcp',
    id: 'custom_tool-1',
    name: 'custom_tool-1',
    config: {
      command: 'node',
      env: { FIXED: '1', RENAMED: '${SOURCE_TOKEN}' },
      envVars: ['OPTIONAL_VAR'],
    },
  }
  expect(encodeServer(withExplicitEnv, targetFor('pi'))).toEqual({
    type: 'stdio',
    command: 'node',
    env: { FIXED: '1', RENAMED: '${SOURCE_TOKEN}' },
  })
  expect(encodeServer(withExplicitEnv, targetFor('cursor'))).toEqual({
    command: 'node',
    env: { FIXED: '1', RENAMED: '${env:SOURCE_TOKEN}' },
  })

  const spaced: Resource = {
    kind: 'mcp',
    id: 'Astro docs',
    name: 'Astro docs',
    config: { command: 'npx', args: ['-y', 'astro-docs'] },
  }
  expect(() => encodeServer(spaced, targetFor('pi'))).toThrow(/不符合 Pi 规范/u)
})

test('inboundCandidates treats non-Codex stdio MCP without omitted envVars as aligned with central repository', async () => {
  const centralMcp: Resource = {
    kind: 'mcp',
    id: 'codebase-memory-mcp',
    name: 'codebase-memory-mcp',
    config: {
      command: '/usr/local/bin/codebase-memory-mcp',
      envVars: ['CBM_CACHE_DIR', 'CBM_RUNTIME_DIR'],
    },
  }
  const cleanLocalMcp: Resource = {
    kind: 'mcp',
    id: 'codebase-memory-mcp',
    name: 'codebase-memory-mcp',
    config: {
      command: '/usr/local/bin/codebase-memory-mcp',
    },
  }
  const targets = await resolveTargets({ home: '/tmp/agentweave-pi-test' })
  const normalized = inboundCandidates(
    [
      {
        id: 'pi:mcp:codebase-memory-mcp',
        targetId: 'pi',
        readers: ['pi', 'cursor', 'antigravity'],
        resource: cleanLocalMcp,
      },
    ],
    [centralMcp],
    [],
    targets,
  )
  const { candidates } = compared(normalized, [centralMcp])
  expect(candidates[0].status).toBe('same')
  expect(candidates[0].conflictWithRepository).toBeUndefined()

  // Multi-platform merged candidate (pi + codex) must still flag conflict when Codex is missing env_vars
  const mergedDrift = inboundCandidates(
    [
      {
        id: 'pi:mcp:codebase-memory-mcp',
        targetId: 'pi',
        readers: ['pi', 'codex'],
        resource: cleanLocalMcp,
      },
    ],
    [centralMcp],
    [],
    targets,
  )
  expect(compared(mergedDrift, [centralMcp]).candidates[0].status).toBe(
    'conflict',
  )
})

test('mergeScanSections treats Pi unpacked plugin MCP without envVars as bundled rather than conflicting', async () => {
  const targets = await resolveTargets({ home: '/tmp/agentweave-pi-test' })
  const pluginMcp: Resource = {
    kind: 'mcp',
    id: 'codebase-memory-mcp',
    name: 'codebase-memory-mcp',
    config: {
      command: '/usr/local/bin/codebase-memory-mcp',
      envVars: ['CBM_CACHE_DIR'],
    },
  }
  const piLocalMcp: Resource = {
    kind: 'mcp',
    id: 'codebase-memory-mcp',
    name: 'codebase-memory-mcp',
    config: {
      command: '/usr/local/bin/codebase-memory-mcp',
    },
  }
  const plugin: Resource = {
    kind: 'plugin',
    id: 'memory-kit',
    name: 'memory-kit',
    format: 'cursor',
    files: {
      '.cursor-plugin/plugin.json': Buffer.from('{}').toString('base64'),
    },
    components: [pluginMcp],
  }
  const merged = await mergeScanSections(targets, [
    {
      candidates: [
        {
          id: 'cursor:plugin:memory-kit',
          targetId: 'cursor',
          resource: plugin,
        },
      ],
      warnings: [],
      issues: [],
      sources: [
        {
          id: 'cursor:plugin:memory-kit',
          targetId: 'cursor',
          path: '/tmp/agentweave-pi-test/.cursor/plugins/local/memory-kit',
        },
      ],
    },
    {
      candidates: [
        {
          id: 'pi:mcp:codebase-memory-mcp',
          targetId: 'pi',
          resource: piLocalMcp,
        },
      ],
      warnings: [],
      issues: [],
      sources: [
        {
          id: 'pi:mcp:codebase-memory-mcp',
          targetId: 'pi',
          path: '/tmp/agentweave-pi-test/.pi/agent/mcp.json',
        },
      ],
    },
  ])
  const piCandidate = merged.candidates.find(
    (c) => c.resource.kind === 'mcp' && c.resource.id === 'codebase-memory-mcp',
  )
  const pluginCandidate = merged.candidates.find(
    (c) => c.resource.kind === 'plugin' && c.resource.id === 'memory-kit',
  )
  expect(pluginCandidate).toBeDefined()
  expect(piCandidate?.bundledBy).toEqual([pluginCandidate!.id])
  expect(piCandidate?.componentConflict).toBeUndefined()
  expect(pluginCandidate?.componentConflict).toBeUndefined()
})
