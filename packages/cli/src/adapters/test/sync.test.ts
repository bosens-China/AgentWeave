import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { pluginFromFiles } from '../../central/plugin/plugin.js'
import { installFixtureAgents } from '../../test/installed-fixture.js'
import { saveExternalAdapter } from '../external/external.js'
import { applySync, previewSync, scanTargets } from '../index.js'
import { convertPlugin } from '../plugin/plugins.js'
import type { SyncOptions } from '../types.js'
import { docsPlugin, home, sync } from './sync-fixture.js'

it('converts an OpenAI portable plugin into Claude, Cursor, and Antigravity packages and identifies skipped hooks', async () => {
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

  const agWarnings: string[] = []
  const agConverted = convertPlugin(
    plugin,
    { id: 'antigravity', name: 'Antigravity', plugin: { kind: 'antigravity' } },
    agWarnings,
  )
  expect(Object.keys(agConverted.files)).toEqual(
    expect.arrayContaining(['plugin.json', 'mcp_config.json']),
  )
  const agParsed = pluginFromFiles(
    agConverted.files,
    agConverted.modes,
    'antigravity',
  )
  expect(agParsed?.components?.map(({ kind }) => kind)).toEqual([
    'skill',
    'mcp',
  ])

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

it('writes external OpenCode JSON adapter HTTP format while preserving comments and unrelated settings', async () => {
  const repositoryRoot = join(home, 'AgentWeave')
  await saveExternalAdapter(repositoryRoot, {
    id: 'opencode',
    name: 'OpenCode',
    root: '~/.config/opencode',
    mcp: {
      path: '~/.config/opencode/opencode.jsonc',
      key: 'mcp',
      format: 'jsonc',
      variant: 'opencode',
    },
  })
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
  await sync({
    home,
    repositoryRoot,
    targetId: 'opencode',
    kinds: ['mcp'],
    resources: [resource],
  })
  const openCode = await readFile(
    join(home, '.config/opencode/opencode.jsonc'),
    'utf8',
  )
  expect(openCode).toContain('Preserve this comment')
  expect(JSON.parse(openCode.replace(/^\s*\/\/.*$/m, '')).mcp).toEqual({
    timeout: { startup: 3000 },
    servers: { docs: { type: 'remote', url: resource.config.url } },
  })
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

it('unpacks plugin components for external adapters without native plugins and keeps native plugin delivery independent of standalone copies', async () => {
  const repositoryRoot = join(home, 'AgentWeave')
  await saveExternalAdapter(repositoryRoot, {
    id: 'opencode',
    name: 'OpenCode',
    root: '~/.config/opencode',
    mcp: {
      path: '~/.config/opencode/opencode.json',
      key: 'mcp',
      format: 'jsonc',
      variant: 'opencode',
    },
  })
  await mkdir(join(home, '.config/opencode'), { recursive: true })
  const plugin = docsPlugin()
  const base = { home, repositoryRoot, resources: [plugin] }
  await sync({ ...base, targetId: 'opencode', kinds: ['plugin'] })
  expect(
    await readFile(
      join(home, '.config/opencode/skills/review/SKILL.md'),
      'utf8',
    ),
  ).toContain('Review documentation')
  expect(
    await readFile(join(home, '.config/opencode/opencode.json'), 'utf8'),
  ).toContain('https://example.com/mcp')

  // On native plugin platforms, plugin installs cleanly as a package
  const native = {
    ...base,
    targetId: 'antigravity',
    kinds: ['plugin'] as SyncOptions['kinds'],
  }
  const plan = await sync(native)
  expect(plan.changes.map((c) => [c.action, c.kind])).toEqual(
    expect.arrayContaining([['add', 'plugin']]),
  )
  expect((await previewSync(native)).changes).toEqual([])
})

it.skipIf(process.platform === 'win32')(
  'keeps independent copies when native plugin installation fails',
  async () => {
    const plugin = docsPlugin()
    const standaloneSkill = plugin.components!.find((c) => c.kind === 'skill')!
    const base = {
      home,
      targetId: 'claude',
      resources: [plugin, standaloneSkill],
    }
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

it('manages only the <!-- agentweave:start --> block in global instructions and leaves external blocks untouched', async () => {
  const claudeDir = join(home, '.claude')
  await mkdir(claudeDir, { recursive: true })
  const claudeMd = join(claudeDir, 'CLAUDE.md')
  await writeFile(
    claudeMd,
    '<!-- loci:start -->\nUse loci CLI\n<!-- loci:end -->\n\nCustom Claude note\n',
  )
  const options: SyncOptions = {
    home,
    targetId: 'claude',
    kinds: ['instructions'],
    resources: [
      {
        kind: 'instructions',
        id: 'agents',
        name: 'AGENTS.md',
        text: 'Always reply in ELI5 style.',
      },
    ],
  }
  await sync(options)
  const written = await readFile(claudeMd, 'utf8')
  expect(written).toContain(
    '<!-- loci:start -->\nUse loci CLI\n<!-- loci:end -->',
  )
  expect(written).toContain('Custom Claude note')
  expect(written).toContain(
    '<!-- agentweave:start -->\nAlways reply in ELI5 style.\n<!-- agentweave:end -->',
  )

  // Editing outside the managed block does NOT cause sync drift
  await writeFile(
    claudeMd,
    written.replace('Custom Claude note', 'Updated note'),
  )
  expect((await previewSync(options)).changes).toEqual([])

  // Removing central global instructions strips ONLY the managed block and keeps the file
  const removeOpts: SyncOptions = {
    home,
    targetId: 'claude',
    kinds: ['instructions'],
    resources: [],
  }
  await sync(removeOpts)
  const afterRemove = await readFile(claudeMd, 'utf8')
  expect(afterRemove).toContain('<!-- loci:start -->')
  expect(afterRemove).toContain('Updated note')
  expect(afterRemove).not.toContain('agentweave:start')
})
