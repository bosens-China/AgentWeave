import { installFixtureAgents } from '../../test/installed-fixture.js'
import type { SyncOptions } from '../types.js'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { pluginFromFiles } from '../../central/plugin.js'
import { applySync, previewSync, scanTargets } from '../index.js'
import { convertPlugin } from '../plugins.js'

let home: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agentweave-adapter-'))
  await installFixtureAgents(home, 'cursor')
})
afterEach(async () => {
  await rm(home, { force: true, recursive: true })
})

const bytes = (value: string) => Buffer.from(value).toString('base64')
const docsPlugin = () => {
  const resource = pluginFromFiles({
    'plugin.json': bytes(
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'docs-helper',
        version: '1.0.0',
        description: 'Read documentation',
      }),
    ),
    'skills/review/SKILL.md': bytes(
      '---\nname: review\ndescription: Review documentation\n---\nReview the changes.',
    ),
    'mcp.json': bytes(
      JSON.stringify({
        mcpServers: {
          docs: { type: 'streamable-http', url: 'https://example.com/mcp' },
        },
      }),
    ),
    'hooks/hooks.json': bytes('{"hooks":{}}'),
  })
  if (!resource?.components) throw new Error('Missing fixture components')
  return { ...resource, components: resource.components }
}

async function sync(options: SyncOptions) {
  const plan = await previewSync(options)
  return applySync({ ...options, revision: plan.revision })
}

it('converts an OpenAI portable plugin into Claude and Cursor packages and identifies skipped hooks', async () => {
  const plugin = docsPlugin()
  const warnings: string[] = []
  const converted = convertPlugin(
    plugin,
    { id: 'claude', name: 'Claude Code', plugin: { kind: 'claude' } },
    warnings,
  )
  const parsed = pluginFromFiles(converted.files, converted.modes, 'claude')
  expect(parsed?.components?.map(({ kind }) => kind)).toEqual(['skill', 'mcp'])
  expect(warnings.join(' ')).toContain('hooks')
  const options: SyncOptions = {
    home,
    targetId: 'cursor',
    kinds: ['plugin'],
    resources: [plugin],
  }
  await sync(options)
  expect((await previewSync(options)).changes).toEqual([])
  const { candidates } = await scanTargets({ home, targetIds: ['cursor'] })
  expect(
    candidates.find(({ resource }) => resource.kind === 'plugin')?.resource
      .components,
  ).toHaveLength(2)
})

it('distributes one component without deleting an unrelated skill', async () => {
  const path = join(home, '.claude/skills/independent')
  await mkdir(path, { recursive: true })
  await writeFile(join(path, 'SKILL.md'), 'Independent skill')
  const options: SyncOptions = {
    home,
    targetId: 'claude',
    kinds: ['skill'],
    keys: ['plugin:docs-helper/skill:review'],
    resources: [docsPlugin()],
  }
  const plan = await sync(options)
  expect(plan.changes.map(({ action, kind }) => [action, kind])).toEqual([
    ['add', 'skill'],
  ])
  expect(await readFile(join(path, 'SKILL.md'), 'utf8')).toBe(
    'Independent skill',
  )
  expect(
    await readFile(join(home, '.claude/skills/review/SKILL.md'), 'utf8'),
  ).toContain('Review the changes')
})

it('writes the current OpenCode and Qwen HTTP format while preserving unrelated settings', async () => {
  await mkdir(join(home, '.config/opencode'), { recursive: true })
  await writeFile(
    join(home, '.config/opencode/opencode.jsonc'),
    '{\n  // Preserve this comment\n  "mcp": { "timeout": { "startup": 3000 } }\n}\n',
  )
  const resource = {
    kind: 'mcp' as const,
    id: 'docs',
    name: 'docs',
    config: { url: 'https://example.com/mcp' },
  }
  const base: Omit<SyncOptions, 'targetId'> = {
    home,
    kinds: ['mcp'],
    resources: [resource],
  }
  await sync({ ...base, targetId: 'opencode' })
  const openCode = await readFile(
    join(home, '.config/opencode/opencode.jsonc'),
    'utf8',
  )
  expect(openCode).toContain('Preserve this comment')
  expect(JSON.parse(openCode.replace(/^\s*\/\/.*$/m, '')).mcp).toEqual({
    timeout: { startup: 3000 },
    servers: { docs: { type: 'remote', url: resource.config.url } },
  })
  await sync({ ...base, targetId: 'qwen' })
  const qwen = JSON.parse(
    await readFile(join(home, '.qwen/settings.json'), 'utf8'),
  )
  expect(qwen.mcpServers.docs).toEqual({ httpUrl: resource.config.url })
})

it.skipIf(process.platform === 'win32')(
  'does not write through a symlinked target root',
  async () => {
    const path = join(home, 'another-skills-directory')
    await mkdir(path, { recursive: true })
    await mkdir(join(home, '.claude'), { recursive: true })
    await symlink(path, join(home, '.claude/skills'), 'dir')
    const opts: SyncOptions = {
      home,
      targetId: 'claude',
      kinds: ['skill'],
      resources: [docsPlugin().components[0]],
    }
    const plan = await previewSync(opts)
    await expect(
      applySync({ ...opts, revision: plan.revision }),
    ).rejects.toThrow(/符号链接/)
    await expect(
      readFile(join(path, 'review/SKILL.md')),
    ).rejects.toHaveProperty('code', 'ENOENT')
  },
)

it('mirrors bundled skills and MCPs according to what the target loads', async () => {
  const plugin = docsPlugin()
  const base = { home, resources: [plugin] }
  await sync({ ...base, targetId: 'opencode', kinds: ['skill', 'mcp'] })
  expect(
    await readFile(
      join(home, '.config/opencode/skills/review/SKILL.md'),
      'utf8',
    ),
  ).toContain('Review documentation')
  expect(
    await readFile(join(home, '.config/opencode/opencode.json'), 'utf8'),
  ).toContain('https://example.com/mcp')
  await sync({ ...base, targetId: 'cursor', kinds: ['skill', 'mcp'] })
  const mixed = {
    ...base,
    targetId: 'cursor',
    cleanDuplicates: true,
    kinds: ['plugin', 'skill', 'mcp'] as SyncOptions['kinds'],
  }
  const plan = await sync(mixed)
  expect(plan.changes.map((c) => [c.action, c.kind])).toEqual(
    expect.arrayContaining([
      ['add', 'plugin'],
      ['delete', 'skill'],
      ['delete', 'mcp'],
    ]),
  )
  expect((await previewSync(mixed)).changes).toEqual([])
  expect(
    (
      await previewSync({
        ...base,
        targetId: 'cursor',
        kinds: ['skill', 'mcp'],
      })
    ).changes,
  ).toEqual([])
})

it.skipIf(process.platform === 'win32')(
  'keeps independent copies when native plugin installation fails',
  async () => {
    const plugin = docsPlugin()
    const base = { home, targetId: 'claude', resources: [plugin] }
    await rm(join(home, '.local/bin/cursor'))
    await installFixtureAgents(home, 'claude')
    await writeFile(join(home, '.local/bin/claude'), '#!/bin/sh\nexit 1\n')
    await sync({ ...base, kinds: ['skill'] })
    const path = join(home, '.claude/skills/review/SKILL.md'),
      original = await readFile(path, 'utf8')
    const options = {
      ...base,
      kinds: ['plugin', 'skill'] as SyncOptions['kinds'],
    }
    const plan = await previewSync(options)
    expect(plan.changes).not.toContainEqual(
      expect.objectContaining({ kind: 'skill', action: 'delete' }),
    )
    await expect(
      applySync({ ...options, revision: plan.revision }),
    ).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(original)
  },
)

it('keeps the Pi override by default and only deletes it when explicitly selected', async () => {
  const root = join(home, '.pi/agent')
  await mkdir(root, { recursive: true })
  const override = join(root, 'AGENTS.override.md')
  await writeFile(override, 'user override')
  const options: SyncOptions = {
    home,
    targetId: 'pi',
    kinds: ['instructions'],
    resources: [
      {
        kind: 'instructions',
        id: 'agents',
        name: 'AGENTS.md',
        text: 'central',
      },
    ],
  }
  const initial = await previewSync(options)
  expect(initial.piOverridePath).toBe(override)
  expect(initial.warnings.join(' ')).toContain('优先读取')
  await applySync({ ...options, revision: initial.revision })
  expect(await readFile(override, 'utf8')).toBe('user override')
  expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toBe('central')
  const remove = { ...options, removePiOverride: true }
  const plan = await previewSync(remove)
  expect(plan.changes).toContainEqual(
    expect.objectContaining({ action: 'delete', path: override }),
  )
  await applySync({ ...remove, revision: plan.revision })
  await expect(readFile(override)).rejects.toHaveProperty('code', 'ENOENT')
  expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toBe('central')
})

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
