import type { SyncRequest } from '@agentweave/protocol'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { installFixtureAgents } from './installed-fixture.js'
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

test('empty reconcile cleans extras, selected validates its keys and keeps unrelated files', async () => {
  const path = await file('.cursor/skills/extra/SKILL.md', 'extra')
  for (const keys of [undefined, []])
    await expect(
      service.run('preview-sync', { ...skillScope, mode: 'selected', keys }),
    ).rejects.toThrow('至少选择一项')
  await expect(
    service.run('preview-sync', { ...skillScope, mode: 'typo' }),
  ).rejects.toThrow('模式无效')
  const status = (await service.run('sync-status')).find(
    (s) => s.targetId === 'cursor',
  )!
  expect(status.extras).toMatchObject([
    { key: 'skill:extra', action: 'delete', localRisk: 'local-only' },
  ])
  expect(
    (await apply({ ...skillScope, mode: 'reconcile', keys: ['skill:stale'] }))
      .changes,
  ).toMatchObject([{ action: 'delete', key: 'skill:extra' }])
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  await file('.cursor/skills/extra/SKILL.md', 'extra')
  await saveSkill('central')
  expect(
    (await apply({ ...skillScope, keys: ['skill:guide'] })).changes,
  ).toMatchObject([{ key: 'skill:guide' }])
  expect(await readFile(path, 'utf8')).toBe('extra')
})

test('records import, distribution and no-op baselines across service restarts', async () => {
  const path = await file(
    '.cursor/skills/guide/SKILL.md',
    skillText('imported'),
  )
  await importLocal('cursor', ['skill'])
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
  await file('.cursor/skills/guide/SKILL.md', skillText('edited again'))
  const legacy = join(home, 'central/agentweave-settings.json')
  const settings = JSON.parse(await readFile(legacy, 'utf8'))
  delete settings.baselines
  await writeFile(legacy, JSON.stringify(settings))
  expect(
    (await service.run('preview-sync', skillScope)).changes[0].localRisk,
  ).toBe('unverified')
})

test('keeps modified independent Skill/MCP copies, cleans identical copies, and skips conflicting central resources', async () => {
  await plugin()
  await saveSkill('plugin')
  const path = await file('.cursor/skills/guide/SKILL.md', skillText('plugin'))
  await file('.cursor/mcp.json', '{"mcpServers":{"echo":{"command":"local"}}}')
  const protectedMcp = await service.run('create-resource', {
    kind: 'mcp',
    id: 'echo',
    transport: 'stdio',
    command: 'same',
  })
  await service.run('create-resource', {
    kind: 'mcp',
    id: 'other',
    transport: 'stdio',
    command: 'node',
  })
  const scope: SyncRequest = {
    ...skillScope,
    kinds: ['skill', 'mcp', 'plugin'],
  }
  const initial = await service.run('preview-sync', scope)
  expect(initial.changes.map((c) => [c.key, c.action])).toEqual(
    expect.arrayContaining([['mcp:other', 'add']]),
  )
  expect(initial.changes.map((c) => c.key)).not.toContain('mcp:echo')
  expect(initial.notices).toContainEqual(
    expect.objectContaining({
      reason: 'providedByPlugin',
      key: 'mcp:echo',
      localRisk: 'unverified',
      retained: 'local-differs',
    }),
  )
  await writeFile(path, skillText('edited'))
  const afterEdit = await service.run('preview-sync', scope)
  expect(afterEdit.changes.map((c) => c.key)).not.toContain('skill:guide')
  await writeFile(path, skillText('edited twice'))
  await expect(
    service.run('apply-sync', { ...scope, revision: afterEdit.revision }),
  ).rejects.toThrow('过期')
  await saveSkill('central conflict')
  await service.run('save-resource', {
    revision: (await service.run('overview', { checkDrift: false }))
      .resourceRevisions['mcp:echo'],
    resource: { ...protectedMcp, config: { command: 'central' } },
    replace: true,
  })
  const selected = await service.run('preview-sync', {
    ...scope,
    mode: 'selected',
    keys: ['skill:guide', 'plugin:pack/skill:guide', 'mcp:other'],
  })
  expect(selected.notices).toContainEqual(
    expect.objectContaining({ key: 'skill:guide', reason: 'pluginConflict' }),
  )
  expect(selected.changes.map((c) => c.key)).toEqual(['mcp:other'])
  const applied = await apply(scope)
  expect(applied.notices).toContainEqual(
    expect.objectContaining({
      reason: 'pluginConflict',
      key: 'skill:guide',
      plugins: ['pack'],
      path: dirname(path),
    }),
  )
  expect(await readFile(path, 'utf8')).toBe(skillText('edited twice'))
  expect(
    JSON.parse(await readFile(join(home, '.cursor/mcp.json'), 'utf8'))
      .mcpServers.echo.command,
  ).toBe('local')
  const status = (await service.run('sync-status')).find(
    (s) => s.targetId === 'cursor',
  )!
  expect(status.pluginConflicts).toEqual({
    'skill:guide': ['pack'],
    'mcp:echo': ['pack'],
  })
  await service.run('save-resource', {
    resource: protectedMcp,
    replace: true,
    revision: (await service.run('overview', { checkDrift: false }))
      .resourceRevisions['mcp:echo'],
  })
  const reset = (await service.run('sync-status')).find(
    (s) => s.targetId === 'cursor',
  )!
  expect(reset.providedByPlugin).toMatchObject({ 'mcp:echo': ['pack'] })
  await apply({
    ...scope,
    kinds: ['skill', 'mcp'],
    targetId: 'opencode',
    mode: 'reconcile',
    preferComponents: ['plugin:pack/skill:guide'],
  })
  expect(
    await readFile(
      join(home, '.config/opencode/skills/guide/SKILL.md'),
      'utf8',
    ),
  ).toBe(skillText('plugin'))
})

test('Pi only suppresses independent skills loaded by the package registration', async () => {
  await installFixtureAgents(home, 'pi')
  await file(
    'external/package.json',
    '{"name":"example","pi":{"skills":["skills"]}}',
  )
  await file('external/skills/guide/SKILL.md', skillText('plugin'))
  const standalone = await file(
    '.pi/agent/skills/guide/SKILL.md',
    skillText('plugin'),
  )
  await saveSkill('plugin')
  const scope: SyncRequest = { targetId: 'pi', kinds: ['skill'] }
  for (const registration of [
    { skills: [] },
    { autoload: false },
    { skills: ['!skills/guide'] },
    { skills: ['guide'] },
  ]) {
    await file(
      '.pi/agent/settings.json',
      JSON.stringify({
        packages: [{ source: join(home, 'external'), ...registration }],
      }),
    )
    const plan = await service.run('preview-sync', scope)
    if (registration.skills?.includes('guide')) {
      expect(plan.changes).toEqual([])
      expect(plan.notices).toContainEqual(
        expect.objectContaining({
          reason: 'providedByPlugin',
          path: dirname(standalone),
        }),
      )
    } else {
      expect(plan.changes).toEqual([])
      expect(plan.notices).toEqual([])
    }
  }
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
  expect(plan.changes).toEqual([])
  expect(plan.notices).toContainEqual(
    expect.objectContaining({
      key: 'skill:guide',
      retained: 'shared',
      affectedTargets: expect.arrayContaining(['Cursor', 'OpenCode']),
    }),
  )
  await writeFile(join(home, '.codex/AGENTS.md'), 'edited')
  plan = await apply(scope)
  expect(plan.changes).toMatchObject([
    {
      action: 'overwrite',
      key: 'instructions:agents',
      localRisk: 'local-modified',
    },
  ])
  expect(await readFile(shared, 'utf8')).toBe(skillText('plugin'))
  await file('.codex/config.toml', '[plugins."pack@custom"]\nenabled=false\n')
  await writeFile(shared, skillText('new edit'))
  const changed = await service.run('preview-sync', scope)
  expect(changed.changes).toEqual([])
  expect(changed.choices).toContain('plugin:pack/skill:guide')
})
