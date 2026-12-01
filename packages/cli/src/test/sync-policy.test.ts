import type { Resource, SyncChange, SyncRequest } from '@agentweave/protocol'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'
import { handleSyncCommand } from '../commands/sync.js'
import type { CliContext, CliRun, CliValues } from '../cli-io.js'

let home: string, service: ReturnType<typeof createService>
const skillText = (body: string) =>
  `---\nname: guide\ndescription: Fixture skill\n---\n${body}\n`
async function file(relative: string, content: string) {
  const path = join(home, relative)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  return path
}
async function apply(request: SyncRequest) {
  const plan = await service.run('preview-sync', request)
  await service.run('apply-sync', { ...request, revision: plan.revision })
  return plan
}
async function importLocal(targetId: string, kinds: string[]) {
  const scan = await service.run('scan', { targetIds: [targetId] })
  return service.run('import', {
    targetIds: [targetId],
    selections: scan.candidates
      .filter((c) => kinds.includes(c.resource.kind))
      .map((c) => ({ id: c.id })),
  })
}
async function plugin() {
  await file(
    '.cursor/plugins/local/pack/.cursor-plugin/plugin.json',
    '{"name":"pack"}',
  )
  await file(
    '.cursor/plugins/local/pack/skills/guide/SKILL.md',
    skillText('plugin'),
  )
  await file(
    '.cursor/plugins/local/pack/.mcp.json',
    '{"mcpServers":{"echo":{"command":"same"}}}',
  )
  await file('.cursor/plugins/local/pack/AGENTS.md', 'global')
  await importLocal('cursor', ['plugin'])
}
async function saveSkill(body: string) {
  const resource: Resource = {
    kind: 'skill',
    id: 'guide',
    name: 'guide',
    files: { 'SKILL.md': Buffer.from(skillText(body)).toString('base64') },
  }
  const revision = (await service.run('overview', { checkDrift: false }))
    .resourceRevisions['skill:guide']
  return service.run('save-resource', {
    resource,
    replace: !!revision,
    revision,
  })
}
function cliContext(values: CliValues, run: CliRun = service.run) {
  return {
    values,
    run,
    print: vi.fn(),
    confirm: async () => true,
    question: vi.fn(),
    chooseCandidates: vi.fn(),
    printPlan: vi.fn(),
  } satisfies CliContext
}
const skillScope: SyncRequest = { targetId: 'cursor', kinds: ['skill'] }
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-sync-risk-'))
  await installFixtureAgents(home, 'cursor', 'codex', 'opencode')
  service = createService({ home, root: join(home, 'central') })
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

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
  service = createService({ home, root: join(home, 'central') })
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

test.each(['before', 'after', 'subset'] as const)(
  'multi-target retries validate the %s contents of a confirmed write',
  async (difference) => {
    await saveSkill('central')
    await file('.cursor/skills/guide/SKILL.md', skillText('local'))
    const extra = await file('.cursor/skills/extra/SKILL.md', 'extra')
    const calls: string[] = []
    const run: CliRun = async (action, body) => {
      calls.push(action)
      if (
        action === 'apply-sync' &&
        calls.filter((a) => a === action).length === 2
      ) {
        await rm(dirname(extra), { recursive: true })
        if (difference === 'before')
          await file('.cursor/skills/guide/SKILL.md', skillText('local edit'))
        if (difference === 'after') await saveSkill('central edit')
      }
      return service.run(action, { ...body })
    }
    const exitCode = process.exitCode
    try {
      const ctx = cliContext(
        { target: ['opencode', 'cursor'], all: true, apply: true, json: true },
        run,
      )
      await handleSyncCommand(['skill'], ctx)
      const result = ctx.print.mock.lastCall?.[0].find(
        (item: SyncRequest) => item.targetId === 'cursor',
      )
      expect(result.status).toBe(difference === 'subset' ? 'applied' : 'failed')
      expect(calls.filter((a) => a === 'apply-sync')).toHaveLength(
        difference === 'subset' ? 3 : 2,
      )
      if (difference !== 'subset')
        expect(result.error).toContain('重新预览后确认')
    } finally {
      process.exitCode = exitCode
    }
  },
)

test('CLI --target can clean an empty category and --all unpacks plugins for targets without plugin support', async () => {
  const ctx = cliContext({ target: ['cursor'], json: true })
  const { print } = ctx
  await file('.cursor/skills/extra/SKILL.md', 'extra')
  await handleSyncCommand(['skill'], ctx)
  expect(print.mock.lastCall?.[0][0].changes).toMatchObject([
    { action: 'delete', key: 'skill:extra' },
  ])
  await plugin()
  ctx.values = { all: true, json: true }
  await handleSyncCommand([], ctx)
  expect(
    print.mock.lastCall?.[0]
      .find((p: SyncRequest) => p.targetId === 'opencode')
      .changes.map((c: SyncChange) => c.key),
  ).toEqual(expect.arrayContaining(['mcp:echo', 'skill:guide']))
  ctx.values = {
    target: ['cursor'],
    resource: ['plugin:pack/skill:guide'],
    json: true,
  }
  await handleSyncCommand([], ctx)
  expect(print.mock.lastCall?.[0][0].changes).toEqual([])
})

test('CLI scopes cleanup and component choices by target for both preview and apply', async () => {
  await saveSkill('central')
  const records: { action: string; body: Partial<SyncRequest> }[] = []
  const ctx = cliContext(
    {
      target: ['cursor', 'opencode'],
      apply: true,
      json: true,
      'clean-shared-on': ['cursor'],
      'clean-duplicates-on': ['opencode'],
      'prefer-component-on': ['cursor=plugin:pack/skill:guide'],
    },
    async (action, body) => {
      if (action === 'preview-sync' || action === 'apply-sync')
        records.push({ action, body: body as SyncRequest })
      return service.run(action, { ...body })
    },
  )
  await handleSyncCommand(['skill'], ctx)
  for (const action of ['preview-sync', 'apply-sync']) {
    expect(
      records.find((r) => r.action === action && r.body.targetId === 'cursor')
        ?.body,
    ).toMatchObject({
      cleanShared: true,
      preferComponents: ['plugin:pack/skill:guide'],
    })
    const other = records.find(
      (r) => r.action === action && r.body.targetId === 'opencode',
    )?.body
    expect(other).toMatchObject({ cleanDuplicates: true })
    expect(other?.cleanShared).toBeUndefined()
    expect(other?.preferComponents).toBeUndefined()
  }
  const invalid = cliContext({
    target: ['cursor'],
    'clean-shared-on': ['codex'],
  })
  await expect(handleSyncCommand([], invalid)).rejects.toThrow('未选中')
})

test('bare CLI sync previews all kinds supported by the target', async () => {
  const target = (
    await service.run('overview', { checkDrift: false })
  ).targets.find((t) => t.id === 'opencode')!
  const expected = await service.run('preview-sync', {
    targetId: target.id,
    kinds: target.deliveryKinds ?? target.kinds,
  })
  const ctx = cliContext({ json: true })
  await handleSyncCommand([target.id], ctx)
  expect(ctx.print).toHaveBeenCalledWith(expected)
})

test('an expired first target needs a fresh confirmation, including explicit revision from a script', async () => {
  await saveSkill('central')
  const extra = await file('.cursor/skills/extra/SKILL.md', skillText('extra'))
  const initial = await service.run('preview-sync', skillScope)
  const code = process.exitCode
  try {
    const run: CliRun = async (action, body) => {
      if (action === 'apply-sync') await rm(extra, { force: true })
      return service.run(action, { ...body })
    }
    const ctx = cliContext({ target: ['cursor'], apply: true, json: true }, run)
    await handleSyncCommand(['skill'], ctx)
    expect(ctx.print.mock.lastCall?.[0]).toMatchObject([
      {
        targetId: 'cursor',
        status: 'failed',
        error: expect.stringContaining('过期'),
      },
    ])
    const scripted = cliContext({
      apply: true,
      json: true,
      revision: initial.revision,
    })
    await expect(
      handleSyncCommand(['cursor', 'skill'], scripted),
    ).rejects.toThrow('过期')
  } finally {
    process.exitCode = code
  }
})
