import { afterEach, beforeEach, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createService } from '../service/index.js'
import { convertPlugin } from '../adapters/plugin-plan.js'
import { pluginFromFiles } from '../central/plugin.js'
import { installFixtureAgents } from './installed-fixture.js'
import type { SyncRequest } from '@agentweave/protocol'

let home: string
let service: ReturnType<typeof createService>
const encode = (text: string) => Buffer.from(text).toString('base64')
const skill = (body: string) =>
  '---\nname: review\ndescription: Review code\n---\n' + body
const scope: SyncRequest = {
  targetId: 'opencode',
  kinds: ['plugin'],
  keys: ['plugin:pack'],
}
const plugin = (name = 'pack', body = 'plugin') =>
  pluginFromFiles(
    {
      '.codex-plugin/plugin.json': encode(JSON.stringify({ name })),
      'skills/review/SKILL.md': encode(skill(body)),
      '.mcp.json': encode(
        JSON.stringify({
          mcpServers: {
            demo: { command: 'node', args: ['./server/main.cjs'] },
          },
        }),
      ),
      'server/main.cjs': encode(
        'console.log(JSON.parse(require("node:fs").readFileSync("server/message.json")).value)',
      ),
      'server/message.json': encode('{"value":"runtime-ok"}'),
    },
    {},
    'codex',
    true,
  )!
async function file(path: string, text: string) {
  const full = join(home, path)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, text)
  return full
}
async function apply(request: SyncRequest) {
  const plan = await service.run('preview-sync', request)
  await service.run('apply-sync', { ...request, revision: plan.revision })
  return plan
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-delivery-'))
  service = createService({ home, root: join(home, 'central') })
  await installFixtureAgents(
    home,
    'opencode',
    'openclaw',
    'codex',
    'cursor',
    'pi',
  )
})
afterEach(() => rm(home, { recursive: true, force: true }))

it('groups one physical source across platforms and reuses its Skill when delivering a whole plugin', async () => {
  const shared = await file('.agents/skills/review/SKILL.md', skill('plugin'))
  const scan = await service.run('scan')
  const rows = scan.candidates.filter((c) => c.resource.id === 'review')
  expect(rows).toHaveLength(1)
  expect(rows[0].readers).toEqual(expect.arrayContaining(['codex', 'opencode']))
  await service.run('save-resource', { resource: plugin() })
  const result = await apply(scope)
  expect(result.sharedSkills?.['skill:review']).toBe(dirname(shared))
  expect(result.changes.some((c) => c.kind === 'skill')).toBe(false)
  const config = JSON.parse(
    await readFile(join(home, '.config/opencode/opencode.json'), 'utf8'),
  )
  const [bin, ...args] = config.mcp.servers.demo.command
  expect(execFileSync(bin, args, { cwd: home, encoding: 'utf8' }).trim()).toBe(
    'runtime-ok',
  )
  expect((await service.run('preview-sync', scope)).changes).toEqual([])
  expect(
    (await apply({ ...scope, targetId: 'openclaw' })).warnings.join(' '),
  ).toContain('mcp:demo')
})

it('backs up a selected conflicting component, survives restart and restores only on a matching fingerprint', async () => {
  const existing = await file(
    '.config/opencode/skills/review/SKILL.md',
    skill('personal'),
  )
  await service.run('save-resource', { resource: plugin() })
  const keep = await apply(scope)
  expect(keep.choices).toContain('plugin:pack/skill:review')
  expect(await readFile(existing, 'utf8')).toBe(skill('personal'))
  await apply({ ...scope, preferComponents: ['plugin:pack/skill:review'] })
  expect(await readFile(existing, 'utf8')).toBe(skill('plugin'))
  service = createService({ home, root: join(home, 'central') })
  await service.run('delete-resource', { key: 'plugin:pack' })
  const removal: SyncRequest = { targetId: 'opencode', kinds: ['plugin'] }
  const planned = await service.run('preview-sync', removal)
  expect(planned.warnings.join(' ')).toContain('恢复')
  await writeFile(existing, skill('manually edited'))
  await expect(
    service.run('apply-sync', { ...removal, revision: planned.revision }),
  ).rejects.toThrow('过期')
  await apply(removal)
  expect(await readFile(existing, 'utf8')).toBe(skill('manually edited'))
  await writeFile(existing, skill('plugin'))
  await apply(removal)
  expect(await readFile(existing, 'utf8')).toBe(skill('personal'))
  expect((await service.run('preview-sync', removal)).changes).toEqual([])
})

it('keeps reused resources after the final reference is released and removes an unchanged managed copy', async () => {
  const original = await file(
    '.config/opencode/skills/review/SKILL.md',
    skill('plugin'),
  )
  for (const name of ['one', 'two']) {
    const p = plugin(name)
    await service.run('save-resource', { resource: p })
    await apply({ ...scope, keys: ['plugin:' + name] })
  }
  await service.run('delete-resource', { key: 'plugin:one' })
  await apply({ targetId: 'opencode', kinds: ['plugin'] })
  let raw = await readFile(join(home, '.config/opencode/opencode.json'), 'utf8')
  expect(raw).toContain('main.cjs')
  await service.run('delete-resource', { key: 'plugin:two' })
  await apply({ targetId: 'opencode', kinds: ['plugin'] })
  raw = await readFile(join(home, '.config/opencode/opencode.json'), 'utf8')
  expect(raw).not.toContain('main.cjs')
  expect(await readFile(original, 'utf8')).toBe(skill('plugin'))
})

it('honors edited central Codex manifests after restart and does not copy missing MCP entries', async () => {
  const foreign = pluginFromFiles(
    {
      '.claude-plugin/plugin.json': encode('{"name":"pack"}'),
      'skills/review/SKILL.md': encode(skill('foreign')),
    },
    {},
    'claude',
    true,
  )!
  await service.run('save-resource', { resource: foreign })
  const manifest = join(
    home,
    'central/codex/plugins/pack/.codex-plugin/plugin.json',
  )
  const json = JSON.parse(await readFile(manifest, 'utf8'))
  await writeFile(manifest, JSON.stringify({ ...json, skills: [] }))
  service = createService({ home, root: join(home, 'central') })
  expect(
    (await service.run('overview', { checkDrift: false })).resources[0]
      .components,
  ).toEqual([])
  expect((await service.run('preview-sync', scope)).changes).toEqual([])
  const broken = plugin('broken')
  delete broken.files!['server/main.cjs']
  await service.run('save-resource', { resource: broken })
  const plan = await service.run('preview-sync', {
    ...scope,
    keys: ['plugin:broken'],
  })
  expect(plan.warnings.join(' ')).toContain('server/main.cjs')
  expect(plan.changes.some((c) => c.kind === 'mcp')).toBe(false)
})

it('delivers a Pi package once and supplements its missing MCP in the same preview', async () => {
  await service.run('save-resource', { resource: plugin() })
  const request = { ...scope, targetId: 'pi' }
  const first = await apply(request)
  expect(first.deliveries?.[0]).toMatchObject({
    method: 'package',
    items: expect.arrayContaining([
      { key: 'skill:review', result: 'package' },
      expect.objectContaining({ key: 'mcp:demo', result: 'write' }),
    ]),
  })
  expect(first.changes.filter((c) => c.kind === 'skill')).toEqual([])
  expect((await service.run('preview-sync', request)).changes).toEqual([])
})

it('launches a converted package MCP outside its installation directory', async () => {
  const pack = convertPlugin(
    plugin(),
    { id: 'claude', name: 'Claude Code', plugin: { kind: 'claude' } },
    [],
  )
  const root = join(home, 'installed')
  for (const [name, bytes] of Object.entries(pack.files)) {
    const path = join(root, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, Buffer.from(bytes, 'base64'))
  }
  const { command, args } = JSON.parse(
    await readFile(join(root, '.mcp.json'), 'utf8'),
  ).mcpServers.demo
  expect(
    execFileSync(
      command,
      args.map((v: string) => v.replaceAll('${CLAUDE_PLUGIN_ROOT}', root)),
      { cwd: home, encoding: 'utf8' },
    ).trim(),
  ).toBe('runtime-ok')
})

it('keeps a conflicting standalone skill and delivers the rest when the package would shadow it', async () => {
  const existing = await file(
    '.cursor/skills/review/SKILL.md',
    skill('personal'),
  )
  await service.run('save-resource', { resource: plugin() })
  const first = await apply({ ...scope, targetId: 'cursor' })
  expect(first.deliveries?.[0]).toMatchObject({
    method: 'components',
    items: expect.arrayContaining([
      expect.objectContaining({ key: 'skill:review', result: 'conflict' }),
      expect.objectContaining({ key: 'mcp:demo', result: 'write' }),
    ]),
  })
  expect(await readFile(existing, 'utf8')).toBe(skill('personal'))
  expect(first.changes.some((c) => c.kind === 'plugin')).toBe(false)
})

it.skipIf(process.platform === 'win32')(
  'groups aliases of the same Skill without merging independent directories',
  async () => {
    const path = await file('.agents/skills/review/SKILL.md', skill('same'))
    await mkdir(join(home, '.config/opencode/skills'), { recursive: true })
    await symlink(
      dirname(path),
      join(home, '.config/opencode/skills/alias'),
      'dir',
    )
    await file(
      '.config/opencode/skills/independent/review/SKILL.md',
      skill('same'),
    )
    const rows = (await service.run('scan')).candidates.filter(
      (c) => c.resource.name === 'review',
    )
    expect(rows).toHaveLength(2)
    expect(
      rows.some(
        (c) => c.readers?.includes('opencode') && c.readers?.includes('codex'),
      ),
    ).toBe(true)
  },
)

it('keeps an untracked native package until selected and restores its original files on removal', async () => {
  const path = await file(
    '.cursor/plugins/local/pack/.cursor-plugin/plugin.json',
    '{"name":"pack","description":"original"}',
  )
  const pack = plugin()
  await service.run('save-resource', { resource: pack })
  const request = { ...scope, targetId: 'cursor' }
  const kept = await apply(request)
  expect(kept.choices).toContain('plugin:pack')
  expect(await readFile(path, 'utf8')).toContain('original')
  await apply({ ...request, preferComponents: ['plugin:pack'] })
  expect(await readFile(path, 'utf8')).not.toContain('original')
  await service.run('delete-resource', { key: 'plugin:pack' })
  await apply({ targetId: 'cursor', kinds: ['plugin'] })
  expect(await readFile(path, 'utf8')).toContain('original')
})

it('reports the chosen provider for each conflicting plugin and never writes a broken MCP dependency', async () => {
  const one = plugin('one', 'first')
  const two = plugin('two', 'second')
  one.files!['server/package.json'] = encode(
    '{"dependencies":{"missing-package":"1.0.0"}}',
  )
  for (const resource of [one, two])
    await service.run('save-resource', { resource })
  const result = await apply({
    ...scope,
    keys: ['plugin:one', 'plugin:two'],
    preferComponents: ['plugin:two/skill:review'],
  })
  const outcome = (id: string, key: string) =>
    result.deliveries
      ?.find((d) => d.key === id)
      ?.items.find((i) => i.key === key)
  expect(outcome('plugin:one', 'skill:review')?.result).toBe('conflict')
  expect(outcome('plugin:two', 'skill:review')?.result).toBe('write')
  expect(outcome('plugin:one', 'mcp:demo')?.reason).toContain('missing-package')
  expect(outcome('plugin:two', 'mcp:demo')?.result).toBe('write')
})

it.skipIf(process.platform === 'win32')(
  'protects a private skill that another platform reads through an individual symlink',
  async () => {
    const path = await file(
      '.config/opencode/skills/review/SKILL.md',
      skill('shared'),
    )
    await mkdir(join(home, '.cursor/skills'), { recursive: true })
    await symlink(dirname(path), join(home, '.cursor/skills/alias'), 'dir')
    const request = { targetId: 'opencode', kinds: ['skill'] as ['skill'] }
    const kept = await apply(request)
    expect(kept.changes).toEqual([])
    expect(kept.sharedCleanupPaths).toContain(dirname(path))
    const cleanup = await service.run('preview-sync', {
      ...request,
      cleanShared: true,
    })
    expect(cleanup.changes[0].affectedTargets).toContain('Cursor')
  },
)

it('shows unavailable Pi components alongside real pending writes and reports partial delivery once aligned', async () => {
  const resource = pluginFromFiles(
    {
      '.codex-plugin/plugin.json': encode('{"name":"pack"}'),
      'skills/review/SKILL.md': encode(skill('sample')),
      'AGENTS.md': encode('instructions'),
      'commands/review.md': encode('command'),
      'hooks/hooks.json': encode('{}'),
    },
    {},
    'codex',
    true,
  )!
  await service.run('save-resource', { resource })
  const request = { ...scope, targetId: 'pi' }
  const key = 'plugin:pack'
  const status = async () =>
    (await service.run('sync-status')).find((row) => row.targetId === 'pi')!
  expect((await status()).statuses[key]).toBe('missing')
  await apply(request)
  expect((await service.run('preview-sync', request)).changes).toEqual([])
  const row = await status()
  expect(row.statuses[key]).toBe('partial')
  expect(
    row.details?.[key]?.componentIssues?.map((issue) => issue.name).sort(),
  ).toEqual(['AGENTS.md', 'commands', 'hooks'])
  expect(
    row.details?.[key]?.componentIssues?.every((issue) =>
      issue.reason.includes('组件适配'),
    ),
  ).toBe(true)
})
