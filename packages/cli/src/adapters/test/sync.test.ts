import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { pluginFromFiles } from '../../central/plugin.js'
import { installFixtureAgents } from '../../test/installed-fixture.js'
import { applySync, previewSync, scanTargets } from '../index.js'
import { convertPlugin } from '../plugins.js'
import type { SyncOptions } from '../types.js'
import { docsPlugin, home, sync } from './sync-fixture.js'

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
