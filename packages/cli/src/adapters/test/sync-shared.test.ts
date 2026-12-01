import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { installFixtureAgents } from '../../test/installed-fixture.js'
import { applySync, previewSync, scanTargets } from '../index.js'
import type { SyncOptions } from '../types.js'
import { bytes, docsPlugin, home, sync } from './sync-fixture.js'

it('warns about differing skills in Pi shared and native directories', async () => {
  const own = join(home, '.pi/agent/skills/review')
  const shared = join(home, '.agents/skills/review')
  await mkdir(own, { recursive: true })
  await mkdir(shared, { recursive: true })
  await writeFile(
    join(own, 'SKILL.md'),
    '---\nname: review\ndescription: Review\n---\nOne',
  )
  await writeFile(
    join(shared, 'SKILL.md'),
    '---\nname: review\ndescription: Review\n---\nTwo',
  )
  const plan = await previewSync({
    home,
    targetId: 'pi',
    kinds: ['skill'],
    resources: [],
  })
  expect(plan.warnings.join(' ')).toContain('内容不同')
})

it('reports shared-directory consumers and conflicting native copies', async () => {
  await installFixtureAgents(home, 'codex', 'qwen', 'windsurf')
  const own = join(home, '.qwen/skills/review')
  const shared = join(home, '.agents/skills/review')
  await mkdir(own, { recursive: true })
  await mkdir(shared, { recursive: true })
  await writeFile(
    join(own, 'SKILL.md'),
    '---\nname: review\ndescription: Review\n---\nOne',
  )
  await writeFile(
    join(shared, 'SKILL.md'),
    '---\nname: review\ndescription: Review\n---\nTwo',
  )
  const plan = await previewSync({
    home,
    targetId: 'codex',
    kinds: ['skill'],
    resources: [],
  })
  expect(plan.warnings.join(' ')).toContain('内容不同')
  expect(plan.changes).toEqual([])
  expect(plan.sharedCleanupPaths).toContain(shared)
  const cleanup = await previewSync({
    home,
    targetId: 'codex',
    kinds: ['skill'],
    resources: [],
    cleanShared: true,
  })
  expect(cleanup.changes[0].affectedTargets).toEqual(
    expect.arrayContaining(['Qwen Code', 'Windsurf']),
  )
})

it('applies both shared-skill previews when applying the first clears the second warning', async () => {
  await installFixtureAgents(home, 'codex', 'qwen')
  const skill = (body: string) =>
    `---\nname: review\ndescription: Review\n---\n${body}`
  const shared = join(home, '.agents/skills/review/SKILL.md')
  const qwenPath = join(home, '.qwen/skills/review/SKILL.md')
  for (const path of [shared, qwenPath]) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, skill('old'))
  }
  const codex: SyncOptions = {
    home,
    targetId: 'codex',
    kinds: ['skill'],
    keys: ['skill:review'],
    resources: [
      {
        kind: 'skill',
        id: 'review',
        name: 'review',
        files: { 'SKILL.md': bytes(skill('new')) },
      },
    ],
  }
  const qwen = { ...codex, targetId: 'qwen' }
  const [first, second] = await Promise.all([
    previewSync(codex),
    previewSync(qwen),
  ])
  expect(second.warnings.join(' ')).toContain('内容不同')
  await applySync({ ...codex, revision: first.revision })
  expect((await previewSync(qwen)).warnings.join(' ')).not.toContain('内容不同')
  await applySync({ ...qwen, revision: second.revision })
  expect(await readFile(qwenPath, 'utf8')).toBe(skill('new'))
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'can sync Codex when an unselected Pi skills directory is unreadable',
  async () => {
    await installFixtureAgents(home, 'codex', 'pi')
    const piSkills = join(home, '.pi/agent/skills')
    await mkdir(piSkills, { recursive: true })
    await chmod(piSkills, 0o111)
    try {
      const options: SyncOptions = {
        home,
        targetId: 'codex',
        kinds: ['skill'],
        resources: [
          {
            kind: 'skill',
            id: 'review',
            name: 'review',
            files: {
              'SKILL.md': bytes(
                '---\nname: review\ndescription: Review\n---\nReview',
              ),
            },
          },
        ],
      }
      const plan = await previewSync(options)
      expect(plan.warnings.join(' ')).toContain('无法核对技能目录')
      expect(plan.changes).toMatchObject([
        { action: 'add', key: 'skill:review' },
      ])
      await applySync({ ...options, revision: plan.revision })
      expect(
        await readFile(join(home, '.agents/skills/review/SKILL.md'), 'utf8'),
      ).toContain('name: review')
    } finally {
      await chmod(piSkills, 0o700)
    }
  },
)

it('writes and reads remote MCP entries in the current Devin format', async () => {
  await installFixtureAgents(home, 'windsurf')
  const url = 'https://example.test/mcp'
  const path = join(
    home,
    process.platform === 'win32' ? 'AppData/Roaming' : '.config',
    'devin/mcp_config.json',
  )
  await mkdir(dirname(path), { recursive: true })
  await writeFile(
    path,
    JSON.stringify({ mcpServers: { sse: { serverUrl: url, type: 'sse' } } }),
  )
  const options: SyncOptions = {
    home,
    targetId: 'windsurf',
    kinds: ['mcp'],
    resources: [
      { kind: 'mcp', id: 'http', name: 'http', config: { url } },
      { kind: 'mcp', id: 'sse', name: 'sse', config: { url, type: 'sse' } },
    ],
  }
  const plan = await sync(options)
  expect(plan.changes.map(({ path }) => path)).toEqual([path, path])
  expect(JSON.parse(await readFile(path, 'utf8')).mcpServers).toEqual({
    http: { url },
    sse: { url, transport: 'sse' },
  })
  const { candidates } = await scanTargets({ home, targetIds: ['windsurf'] })
  expect(
    candidates.find(({ resource }) => resource.id === 'sse')?.resource.config,
  ).toEqual({ url, type: 'sse' })
  expect((await previewSync(options)).changes).toEqual([])
})

it('scans and warns about legacy Windsurf MCP entries while syncing the Devin file', async () => {
  await installFixtureAgents(home, 'windsurf')
  const options: SyncOptions = {
    home,
    targetId: 'windsurf',
    kinds: ['mcp'],
    resources: [
      { kind: 'mcp', id: 'docs', name: 'docs', config: { command: 'docs' } },
    ],
  }
  await mkdir(join(home, '.codeium/windsurf'), { recursive: true })
  const legacy = join(home, '.codeium/windsurf/mcp_config.json')
  const raw = '{"mcpServers":{"legacy":{"command":"old"}}}'
  await writeFile(legacy, raw)
  const scan = await scanTargets({ home, targetIds: ['windsurf'] })
  expect(scan.candidates.map(({ resource }) => resource.id)).toContain('legacy')
  const plan = await sync(options)
  expect(plan.warnings.join(' ')).toContain(`${legacy} 加载 MCP：legacy`)
  expect(plan.changes[0].path).toBe(
    join(
      home,
      process.platform === 'win32' ? 'AppData/Roaming' : '.config',
      'devin/mcp_config.json',
    ),
  )
  expect(await readFile(legacy, 'utf8')).toBe(raw)
})

it('allows skill distribution when the separate plugin registry is unreadable', async () => {
  await mkdir(join(home, '.codex'), { recursive: true })
  await writeFile(join(home, '.codex/config.toml'), '[incomplete')
  const options: SyncOptions = {
    home,
    targetId: 'codex',
    kinds: ['skill'],
    resources: [docsPlugin()],
  }
  const plan = await sync(options)
  expect(plan.warnings.join(' ')).toContain('无法核对')
  expect(
    await readFile(join(home, '.agents/skills/review/SKILL.md'), 'utf8'),
  ).toContain('Review documentation')
  expect(await readFile(join(home, '.codex/config.toml'), 'utf8')).toBe(
    '[incomplete',
  )
})
