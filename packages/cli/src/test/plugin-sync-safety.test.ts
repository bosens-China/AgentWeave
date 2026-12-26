import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { encodeBase64 as b64, encodeJson, decodeBase64 } from '@agentweave/core'
import {
  type Resource,
  type SyncRequest,
  upsertManagedBlock,
} from '@agentweave/protocol'
import { installFixtureAgents } from './installed-fixture.js'
import { createService } from '../service/index.js'
import { discoverResources, pluginFromFiles } from '../central/plugin/plugin.js'
import { canonicalizeImportedPlugin } from '../central/plugin/canonicalize.js'
import { convertPlugin } from '../adapters/plugin/plugin-convert.js'
import { fingerprint, readTree } from '../adapters/files.js'
import { syncHash } from '../adapters/sync/ledger/sync-baseline.js'

let home: string
let service: ReturnType<typeof createService>
let instructions: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-sync-safety-'))
  await installFixtureAgents(home, 'pi', 'cursor')
  await mkdir(join(home, '.pi/agent'), { recursive: true })
  instructions = join(home, '.pi/agent/AGENTS.md')
  service = createService({ home, root: join(home, 'store') })
})
afterEach(async () => rm(home, { recursive: true, force: true }))

const pi: SyncRequest = { targetId: 'pi', kinds: ['plugin'] }
async function sync(request = pi) {
  const preview = await service.run('preview-sync', request)
  await service.run('apply-sync', { ...request, revision: preview.revision })
  return preview
}
function plugin(files: Record<string, string>, name = 'kit') {
  return pluginFromFiles(
    { 'plugin.json': encodeJson({ name }), ...files },
    {},
    'portable',
    true,
  )!
}
const mcp = {
  'mcp.json': encodeJson({
    mcpServers: { docs: { url: 'https://example.org/mcp' } },
  }),
}
const skill = {
  'skills/x/SKILL.md': b64('---\nname: x\ndescription: sample\n---\nTest'),
}
async function save(resource: Resource) {
  const revision = (await service.run('overview', { checkDrift: false }))
    .resourceRevisions['plugin:' + resource.id]
  await service.run('save-resource', {
    resource,
    ...(revision && { revision, replace: true }),
  })
}

it('rejects nested markers without claiming a successful delivery', async () => {
  for (const marker of ['agentweave:start', 'agentweave:other:end']) {
    expect(() =>
      upsertManagedBlock(null, '<!-- ' + marker + ' -->', 'agentweave:kit'),
    ).toThrow()
  }
  await save(
    plugin({
      ...skill,
      'rules/r.md': b64(
        '<!-- agentweave:start -->\nBad\n<!-- agentweave:end -->',
      ),
    }),
  )
  const result = await sync()
  expect(result.warnings.join()).toContain('保留标记')
  expect(result.deliveries?.[0].items).toContainEqual(
    expect.objectContaining({ key: 'rules', result: 'skip' }),
  )
  await expect(readFile(instructions)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('preserves identical unmanaged text when removing a plugin via prune', async () => {
  await writeFile(instructions, 'Keep this.\n')
  await save(plugin({ ...skill, 'rules/r.md': b64('Keep this.') }))
  await sync()
  expect(await readFile(instructions, 'utf8')).toContain('agentweave:kit:start')
  await service.run('delete-resource', { key: 'plugin:kit' })
  const prunePlan = await service.run('preview-prune', { targetIds: ['pi'] })
  await service.run('apply-prune', {
    targetIds: ['pi'],
    revision: prunePlan.revision,
  })
  expect(await readFile(instructions, 'utf8')).toBe('Keep this.\n')
})

it('retires only the requested detached MCP rule on selective delete and preserves independent blocks', async () => {
  const independent = upsertManagedBlock(
    null,
    'Standalone',
    'agentweave:other',
  ).text
  await writeFile(instructions, independent)
  await save(plugin({ ...mcp, 'rules/r.md': b64('From kit') }))
  await sync()
  const inspected = await service.run('inspect-target-instructions', {
    targetIds: ['pi'],
  })
  expect(inspected.files[0].pluginBlocks).toContainEqual(
    expect.objectContaining({ pluginName: 'kit', status: 'installed' }),
  )
  await service.run('delete-resource', { key: 'plugin:kit' })
  await sync({ ...pi, keys: ['plugin:different'] })
  expect(await readFile(instructions, 'utf8')).toContain('From kit')
  const result = await sync({ ...pi, keys: ['plugin:kit'] })
  expect(result.changes.map((c) => c.key)).toContain('instructions:plugin:kit')
  expect(await readFile(instructions, 'utf8')).toBe(independent)
  const pruneMcp = await service.run('preview-prune', {
    targetIds: ['pi'],
    kinds: ['mcp'],
  })
  expect(pruneMcp.items.map((i) => i.key)).toContain('mcp:docs')
})

it('honors explicit opt-out from a scoped repository without evaluating its code', async () => {
  const files = { ...mcp, 'rules/r.md': b64('No global writes') }
  await save(plugin(files))
  await sync()
  const [scoped] = discoverResources(
    {
      'agentweave.config.ts': b64(
        "throw new Error('must never execute'); export default defineConfig({rules:{fallbackToInstructions:false}})",
      ),
      'agentweave/plugin.json': encodeJson({ name: 'kit' }),
      'agentweave/mcp.json': files['mcp.json'],
      'agentweave/rules/r.md': files['rules/r.md'],
    },
    {},
    'demo',
  )
  await save(scoped)
  await sync()
  await expect(readFile(instructions)).rejects.toMatchObject({ code: 'ENOENT' })
  await save(
    plugin({
      ...files,
      'agentweave.config.json': encodeJson({ rules: false }),
    }),
  )
  expect((await sync()).changes).toEqual([])
})

it.each([false, true])(
  'delivers Pi overlays and manifest overrides with skills=%s',
  async (withSkill) => {
    const r = plugin({
      ...(withSkill && skill),
      'scripts/helper.js': b64('export default 1'),
      '.pi/extensions/guard.ts': b64(
        "export {default} from '../scripts/helper.js'",
      ),
      '.pi/themes/t.json': encodeJson({}),
      '.pi/prompts/p.md': b64('prompt'),
      '.pi/package.json': encodeJson({
        pi: { changelogPath: './CHANGELOG.md' },
      }),
    })
    r.modes = { '.pi/extensions/guard.ts': 0o755, 'scripts/helper.js': 0o755 }
    await save(r)
    await sync()
    const settings = JSON.parse(
      await readFile(join(home, '.pi/agent/settings.json'), 'utf8'),
    )
    const tree = await readTree(settings.packages[0])
    expect(decodeBase64(tree.files['extensions/guard.ts'])).toContain(
      '../scripts/helper.js',
    )
    expect(decodeBase64(tree.files['scripts/helper.js'])).toBe(
      'export default 1',
    )
    if (process.platform !== 'win32')
      expect(tree.modes?.['scripts/helper.js']).toBe(0o755)
    if (process.platform !== 'win32')
      expect(tree.modes?.['extensions/guard.ts']).toBe(0o755)
    expect(JSON.parse(decodeBase64(tree.files['package.json'])).pi).toEqual({
      ...(withSkill && { skills: ['./skills'] }),
      extensions: ['./extensions'],
      themes: ['./themes'],
      prompts: ['./prompts'],
      changelogPath: './CHANGELOG.md',
    })
    expect((await service.run('preview-sync', pi)).changes).toEqual([])
  },
)

it('migrates raw ledger and pending hashes without storing backups and leaves removed plugin untracked', async () => {
  const scope: SyncRequest = { targetId: 'cursor', kinds: ['plugin'] }
  const root = join(home, '.cursor/plugins/local/kit')
  await mkdir(join(root, '.cursor-plugin'), { recursive: true })
  const original = '{"name":"kit","description":"original"}'
  await writeFile(join(root, '.cursor-plugin/plugin.json'), original)
  await save(plugin(skill))
  await sync(scope)
  const ledgerPath = join(home, '.agentweave/distribution/cursor.json')
  const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'))
  const tree = await readTree(root)
  const legacy = fingerprint({ files: tree.files, modes: tree.modes ?? {} })
  ledger['plugin:kit'].hash = legacy
  for (const path of [ledgerPath, ledgerPath + '.pending'])
    await writeFile(path, JSON.stringify(ledger))
  await sync(scope)
  const migrated = JSON.parse(await readFile(ledgerPath, 'utf8'))
  expect(migrated['plugin:kit'].hash).toBe(
    syncHash({ ...plugin(skill), ...tree }),
  )
  expect(migrated['plugin:kit'].backup).toBeUndefined()
  await expect(readFile(ledgerPath + '.pending')).rejects.toMatchObject({
    code: 'ENOENT',
  })
  await save(plugin({ ...skill, 'CHANGELOG.md': b64('v2') }))
  await sync(scope)
  await service.run('delete-resource', { key: 'plugin:kit' })
  const afterDelete = await sync(scope)
  expect(afterDelete.changes).toEqual([])
  expect(afterDelete.untracked).toContainEqual(
    expect.objectContaining({ kind: 'plugin', key: 'plugin:kit' }),
  )
})

it('preserves native matchers, and promotes scripts only with portable hooks', () => {
  const path = 'hooks/hooks.json'
  const script = 'hooks/start.sh'
  for (const matcher of ['startup', undefined]) {
    const hooks = encodeJson({
      hooks: {
        SessionStart: [
          {
            matcher,
            hooks: [
              {
                type: 'command',
                command: '${CLAUDE_PLUGIN_ROOT}/hooks/start.sh',
              },
            ],
          },
        ],
      },
    })
    const original = pluginFromFiles(
      {
        '.claude-plugin/plugin.json': encodeJson({ name: 'kit' }),
        [path]: hooks,
        [script]: b64('echo hi'),
      },
      { [script]: 0o755 },
      'claude',
      true,
    )!
    const stored = canonicalizeImportedPlugin(original)
    const target = (id: 'claude' | 'cursor') =>
      convertPlugin(stored, { id, name: id, plugin: { kind: id } }, [])
    if (matcher) {
      expect(
        JSON.parse(decodeBase64(target('claude').files[path])).hooks
          .SessionStart[0].matcher,
      ).toBe('startup')
    } else {
      expect(stored.format).toBe('portable')
      const cursor = target('cursor')
      expect(cursor.files[script]).toBe(b64('echo hi'))
      expect(cursor.modes?.[script]).toBe(0o755)
      expect(decodeBase64(cursor.files[path])).toContain(
        '${CURSOR_PLUGIN_ROOT}/hooks/start.sh',
      )
    }
  }
})

it('keeps native source if a round trip changes rules or drops extra hook metadata', () => {
  const cases: Record<string, string>[] = [
    {
      'rules/manual.md': b64(
        '---\ntrigger: manual\ndescription: Team\n---\nManual only',
      ),
    },
    {
      'hooks.json': encodeJson({
        first: {
          enabled: true,
          Stop: [{ type: 'command', command: 'echo one' }],
        },
        second: {
          enabled: true,
          Stop: [{ type: 'command', command: 'echo two' }],
        },
      }),
    },
  ]
  for (const files of cases) {
    const original = pluginFromFiles(
      { 'plugin.json': encodeJson({ name: 'kit' }), ...files },
      {},
      'antigravity',
      true,
    )!
    expect(canonicalizeImportedPlugin(original)).toBe(original)
    expect(
      convertPlugin(
        original,
        {
          id: 'antigravity',
          name: 'Antigravity',
          plugin: { kind: 'antigravity' },
        },
        [],
      ).files,
    ).toEqual(original.files)
  }
})

it('gives a package config precedence over the repository default', async () => {
  const [scoped] = discoverResources(
    {
      'agentweave.config.json': encodeJson({ rules: true }),
      'packages/kit/agentweave.config.ts': b64(
        'export default { rules: false }',
      ),
      'packages/kit/agentweave/plugin.json': encodeJson({ name: 'kit' }),
      'packages/kit/agentweave/mcp.json': mcp['mcp.json'],
      'packages/kit/agentweave/rules/r.md': b64('Never global'),
    },
    {},
    'repo',
  )
  await save(scoped)
  const result = await sync()
  expect(result.changes.map((c) => c.key)).toEqual(['mcp:docs'])
})

it('does not retire rules when an MCP conflict is awaiting a decision', async () => {
  await save(plugin({ ...mcp, 'rules/r.md': b64('Keep on conflict') }))
  await sync()
  await save(
    plugin(
      {
        'mcp.json': encodeJson({
          mcpServers: { docs: { url: 'https://example.com/other' } },
        }),
      },
      'other',
    ),
  )
  const plan = await service.run('preview-sync', pi)
  expect(plan.choices).toContain('plugin:kit/mcp:docs')
  expect(plan.changes.some((c) => c.kind === 'instructions')).toBe(false)
})

it('preserves plugin data and resolves hook aliases in management sync', async () => {
  const input = plugin({
    'mcp.json': encodeJson({
      mcpServers: {
        docs: {
          command: 'node',
          args: ['${PLUGIN_DATA}/db'],
          env: { DATA: '${PLUGIN_DATA}', TOKEN: '${DOCS_TOKEN}' },
        },
      },
    }),
    'hooks.json': encodeJson({
      hooks: { PreToolUse: [{ matcher: '@shell|MyTool', command: 'guard' }] },
    }),
  })
  const warnings: string[] = []
  const tree = convertPlugin(
    input,
    { id: 'cursor', name: 'Cursor', plugin: { kind: 'cursor' } },
    warnings,
  )
  expect(
    JSON.parse(decodeBase64(tree.files['mcp.json'])).mcpServers.docs,
  ).toMatchObject({
    args: ['${PLUGIN_DATA}/db'],
    env: { DATA: '${PLUGIN_DATA}', TOKEN: '${env:DOCS_TOKEN}' },
  })
  expect(
    JSON.parse(decodeBase64(tree.files['hooks/hooks.json'])).hooks.preToolUse[0]
      .matcher,
  ).toBe('Shell|Bash|MyTool')
  expect(warnings.filter((w) => w.includes('PLUGIN_DATA'))).toEqual([
    expect.stringContaining('用户缓存目录'),
  ])

  const claudeWarnings: string[] = []
  const claudeTree = convertPlugin(
    input,
    { id: 'claude', name: 'Claude Code', plugin: { kind: 'claude' } },
    claudeWarnings,
  )
  expect(
    JSON.parse(decodeBase64(claudeTree.files['.mcp.json'])).mcpServers.docs,
  ).toMatchObject({
    args: ['${CLAUDE_PLUGIN_DATA}/db'],
    env: { DATA: '${CLAUDE_PLUGIN_DATA}', TOKEN: '${DOCS_TOKEN}' },
  })
  expect(claudeWarnings.filter((w) => w.includes('PLUGIN_DATA'))).toEqual([])
  await save(input)
  const preview = await sync()
  expect(preview.warnings.join()).toContain('用户缓存目录')
  expect(await readFile(join(home, '.pi/agent/mcp.json'), 'utf8')).toContain(
    '${PLUGIN_DATA}/db',
  )
})
