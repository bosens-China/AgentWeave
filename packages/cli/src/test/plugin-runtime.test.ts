import { expect, it } from 'vitest'
import { decodeBase64, encodeJson } from '@agentweave/core'
import { validateExternalAdapter } from '../adapters/external/external-validation.js'
import { convertPlugin } from '../adapters/plugin/plugin-convert.js'
import { pluginFromFiles } from '../central/plugin/plugin.js'

const adapter = { id: 'sample', name: 'Sample', root: '~/.sample' }
const pluginSpec = {
  installDir: 'plugins',
  hooksFormat: 'cursor',
  hooksPath: 'custom.json',
  hookToolAliases: { shell: 'Run' },
  supportsPluginData: true,
}

it('uses external adapter runtime declarations for sync and honors matcher overrides', () => {
  const spec = validateExternalAdapter({ ...adapter, pluginSpec }).pluginSpec!
  const input = pluginFromFiles(
    {
      'plugin.json': encodeJson({ name: 'demo' }),
      'hooks.json': encodeJson({
        hooks: {
          PreToolUse: [
            { command: 'guard', matcher: '@shell|Other' },
            {
              command: 'check',
              args: ['${PLUGIN_DATA}/db'],
              matcher: '@shell',
              options: { sample: { matcher: '@missing', extra: 1 } },
            },
          ],
        },
      }),
    },
    {},
    'portable',
    true,
  )!
  const warnings: string[] = []
  const tree = convertPlugin(
    input,
    { ...adapter, plugin: { kind: 'custom', spec } },
    warnings,
  )
  const handlers = JSON.parse(decodeBase64(tree.files['custom.json'])).hooks
    .preToolUse
  expect(handlers[0].matcher).toBe('Run|Other')
  expect(handlers[1]).toEqual({ command: 'check ${PLUGIN_DATA}/db', extra: 1 })
  expect(warnings.join()).toContain('@missing')
  expect(warnings.join()).not.toContain('PLUGIN_DATA')
})

it.each([
  { supportsPluginData: 'false' },
  { hookToolAliases: { shell: null } },
  { hookToolAliases: { '@shell': 'Shell' } },
])('rejects malformed adapter runtime declarations', (invalid) => {
  expect(() =>
    validateExternalAdapter({
      ...adapter,
      pluginSpec: { ...pluginSpec, ...invalid },
    }),
  ).toThrow(/pluginSpec\./)
})

const servers = { test: { command: 'node', args: ['${PLUGIN_DATA}/db'] } }
it.each([
  [{}, true],
  [{ mcpServers: servers }, true],
  [{ mcpServers: './conf/mcp.json' }, true],
  [{ mcpServers: ['./conf/clean.json', './conf/mcp.json'] }, true],
  [{ mcpServers: './conf/clean.json' }, false],
] as const)(
  'checks native plugin declarations without rewriting files (%j)',
  (manifest, warn) => {
    const input = pluginFromFiles(
      {
        '.cursor-plugin/plugin.json': encodeJson({ name: 'demo', ...manifest }),
        ...(!warn || !('mcpServers' in manifest)
          ? { '.mcp.json': encodeJson({ mcpServers: servers }) }
          : {}),
        'conf/clean.json': encodeJson({
          mcpServers: { other: { command: 'node' } },
        }),
        'conf/mcp.json': encodeJson({ mcpServers: servers }),
      },
      {},
      'cursor',
      true,
    )!
    const warnings: string[] = []
    const tree = convertPlugin(
      input,
      { id: 'cursor', name: 'Cursor', plugin: { kind: 'cursor' } },
      warnings,
    )
    expect(tree.files).toEqual(input.files)
    expect(warnings.join().includes('PLUGIN_DATA')).toBe(warn)
  },
)
