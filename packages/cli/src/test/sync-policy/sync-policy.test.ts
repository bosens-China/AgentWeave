import type { SyncRequest } from '@agentweave/protocol'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import {
  apply,
  file,
  home,
  importLocal,
  plugin,
  saveSkill,
  service,
  skillScope,
  skillText,
  restartService,
} from './sync-policy-fixture.js'

test('empty sync reports untracked instead of deleting, prune cleans extras, and selected validates its keys', async () => {
  const path = await file('.gemini/config/skills/extra/SKILL.md', 'extra')
  for (const keys of [undefined, []])
    await expect(
      service.run('preview-sync', { ...skillScope, mode: 'selected', keys }),
    ).rejects.toThrow('至少选择一项')
  await expect(
    service.run('preview-sync', { ...skillScope, mode: 'typo' }),
  ).rejects.toThrow('模式无效')
  const preview = await service.run('preview-sync', {
    ...skillScope,
    mode: 'reconcile',
  })
  expect(preview.changes).toEqual([])
  expect(preview.untracked).toContainEqual(
    expect.objectContaining({ kind: 'skill', key: 'skill:extra' }),
  )
  expect(await readFile(path, 'utf8')).toBe('extra')

  const prunePlan = await service.run('preview-prune', {
    targetIds: ['antigravity'],
    kinds: ['skill'],
  })
  expect(prunePlan.items).toContainEqual(
    expect.objectContaining({ kind: 'skill', key: 'skill:extra' }),
  )
  await service.run('apply-prune', {
    targetIds: ['antigravity'],
    kinds: ['skill'],
    revision: prunePlan.revision,
  })
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  await file('.gemini/config/skills/extra/SKILL.md', 'extra')
  await saveSkill('central')
  expect(
    (await apply({ ...skillScope, keys: ['skill:guide'] })).changes,
  ).toMatchObject([{ key: 'skill:guide' }])
  expect(await readFile(path, 'utf8')).toBe('extra')
})

test('records import, distribution and no-op baselines across service restarts', async () => {
  const path = await file(
    '.gemini/config/skills/guide/SKILL.md',
    skillText('imported'),
  )
  await importLocal('antigravity', ['skill'])
  restartService()
  await writeFile(path, skillText('local'))
  expect(
    (await service.run('preview-sync', skillScope)).changes[0].localRisk,
  ).toBe('local-modified')
  await saveSkill('central')
  const plan = await apply(skillScope)
  expect(plan.changes[0].localRisk).toBe('both-modified')
  await saveSkill('central again')
  expect(
    (await service.run('preview-sync', skillScope)).changes[0].localRisk,
  ).toBeUndefined()
  await writeFile(path, skillText('central again'))
  expect((await apply(skillScope)).changes).toEqual([])
  await writeFile(path, skillText('edited again'))
  expect(
    (await service.run('preview-sync', skillScope)).changes[0].localRisk,
  ).toBe('local-modified')
  await rm(dirname(path), { recursive: true })
  expect((await service.run('preview-sync', skillScope)).changes).toMatchObject(
    [{ action: 'add', localRisk: 'local-modified' }],
  )
  await file('.gemini/config/skills/guide/SKILL.md', skillText('edited again'))
  const legacy = join(home, 'central/agentweave-settings.json')
  const settings = JSON.parse(await readFile(legacy, 'utf8'))
  delete settings.baselines
  await writeFile(legacy, JSON.stringify(settings))
  expect(
    (await service.run('preview-sync', skillScope)).changes[0].localRisk,
  ).toBe('unverified')
})

test('delivers plugins and standalone Skill/MCP independently without cross-channel blocking', async () => {
  await plugin()
  await saveSkill('central')
  const path = await file(
    '.gemini/config/skills/guide/SKILL.md',
    skillText('local'),
  )
  await file(
    '.gemini/config/mcp_config.json',
    '{"mcpServers":{"echo":{"command":"local"}}}',
  )
  await service.run('create-resource', {
    kind: 'mcp',
    id: 'echo',
    transport: 'stdio',
    command: 'central',
  })
  await service.run('create-resource', {
    kind: 'mcp',
    id: 'other',
    transport: 'stdio',
    command: 'node',
  })
  const scope: SyncRequest = {
    targetId: 'antigravity',
    kinds: ['skill', 'mcp', 'plugin'],
  }
  const initial = await service.run('preview-sync', scope)
  expect(initial.changes.map((c) => [c.key, c.action])).toEqual(
    expect.arrayContaining([
      ['skill:guide', 'overwrite'],
      ['mcp:echo', 'overwrite'],
      ['mcp:other', 'add'],
    ]),
  )
  await writeFile(path, skillText('edited twice'))
  await expect(
    service.run('apply-sync', { ...scope, revision: initial.revision }),
  ).rejects.toThrow('过期')

  await apply(scope)
  expect(await readFile(path, 'utf8')).toBe(skillText('central'))
  expect(
    JSON.parse(
      await readFile(join(home, '.gemini/config/mcp_config.json'), 'utf8'),
    ).mcpServers.echo.command,
  ).toBe('central')

  // On platforms without native plugin support (OpenCode), plugin unpack and standalone skill overwrite independently
  await apply({
    targetId: 'opencode',
    kinds: ['plugin'],
    mode: 'reconcile',
  })
  const opencodeSkill = join(home, '.config/opencode/skills/guide/SKILL.md')
  expect(await readFile(opencodeSkill, 'utf8')).toBe(skillText('plugin'))

  await apply({
    targetId: 'opencode',
    kinds: ['skill'],
    mode: 'reconcile',
  })
  expect(await readFile(opencodeSkill, 'utf8')).toBe(skillText('central'))
})

test('active plugins never suppress global instructions, and shared Skill consumers keep their copy', async () => {
  const manifest = '.codex/plugins/cache/custom/pack/1'
  await file('.codex/config.toml', '[plugins."pack@custom"]\nenabled=true\n')
  await file(
    `${manifest}/.codex-plugin/plugin.json`,
    '{"name":"pack","skills":"./skills/"}',
  )
  await file(`${manifest}/skills/guide/SKILL.md`, skillText('plugin'))
  await file(`${manifest}/AGENTS.md`, 'global')
  const shared = await file(
    '.agents/skills/guide/SKILL.md',
    skillText('plugin'),
  )
  await file('.codex/AGENTS.md', 'global')
  const { candidates } = await service.run('scan', { targetIds: ['codex'] })
  expect(
    candidates.find((c) => c.resource.kind === 'instructions')?.bundledBy,
  ).toBeUndefined()
  await importLocal('codex', ['instructions', 'plugin'])
  const scope: SyncRequest = {
    targetId: 'codex',
    kinds: ['skill', 'instructions'],
  }
  let plan = await apply(scope)
  expect(plan.changes).toMatchObject([
    { action: 'overwrite', key: 'instructions:agents' },
  ])
  expect(await readFile(join(home, '.codex/AGENTS.md'), 'utf8')).toBe(
    '<!-- agentweave:start -->\nglobal\n<!-- agentweave:end -->\n',
  )
  // Shared skill is preserved by sync and reported in untracked (never implicitly deleted)
  expect(plan.untracked).toContainEqual(
    expect.objectContaining({
      kind: 'skill',
      key: 'skill:guide',
      path: dirname(shared),
      shared: true,
    }),
  )
  expect(await readFile(shared, 'utf8')).toBe(skillText('plugin'))
  await writeFile(
    join(home, '.codex/AGENTS.md'),
    '<!-- agentweave:start -->\nedited\n<!-- agentweave:end -->\n',
  )
  plan = await apply(scope)
  expect(plan.changes).toMatchObject([
    {
      action: 'overwrite',
      key: 'instructions:agents',
      localRisk: 'local-modified',
    },
  ])
  expect(await readFile(shared, 'utf8')).toBe(skillText('plugin'))
})
