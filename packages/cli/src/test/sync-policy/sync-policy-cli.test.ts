import type { SyncChange, SyncRequest } from '@agentweave/protocol'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { CliRun } from '../../cli-io.js'
import { handleSyncCommand } from '../../commands/sync.js'
import {
  cliContext,
  file,
  home,
  plugin,
  saveSkill,
  service,
  skillScope,
  skillText,
} from './sync-policy-fixture.js'

test.each(['before', 'after', 'subset'] as const)(
  'multi-target retries validate the %s contents of a confirmed write',
  async (difference) => {
    await saveSkill('central')
    await service.run('create-resource', {
      kind: 'skill',
      id: 'second',
      description: 'Second skill',
      text: 'Second central',
    })
    await file('.gemini/config/skills/guide/SKILL.md', skillText('local'))
    const calls: string[] = []
    const run: CliRun = async (action, body) => {
      calls.push(action)
      if (
        action === 'apply-sync' &&
        calls.filter((a) => a === action).length === 2
      ) {
        const secondRaw = await readFile(
          join(home, 'central/store/skills/second/SKILL.md'),
          'utf8',
        )
        await file('.gemini/config/skills/second/SKILL.md', secondRaw)
        if (difference === 'before')
          await file(
            '.gemini/config/skills/guide/SKILL.md',
            skillText('local edit'),
          )
        if (difference === 'after') await saveSkill('central edit')
      }
      return service.run(action, { ...body })
    }
    const exitCode = process.exitCode
    try {
      const ctx = cliContext(
        {
          target: ['opencode', 'antigravity'],
          all: true,
          apply: true,
          json: true,
        },
        run,
      )
      await handleSyncCommand(['skill'], ctx)
      const result = ctx.print.mock.lastCall?.[0].find(
        (item: SyncRequest) => item.targetId === 'antigravity',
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

test('CLI --target reports untracked extras on empty category and --all unpacks plugins for targets without plugin support', async () => {
  const ctx = cliContext({ target: ['antigravity'], json: true })
  const { print } = ctx
  await file('.gemini/config/skills/extra/SKILL.md', 'extra')
  await handleSyncCommand(['skill'], ctx)
  expect(print.mock.lastCall?.[0][0].changes).toEqual([])
  expect(print.mock.lastCall?.[0][0].untracked).toContainEqual(
    expect.objectContaining({ kind: 'skill', key: 'skill:extra' }),
  )
  await plugin()
  ctx.values = { all: true, json: true }
  await handleSyncCommand([], ctx)
  expect(
    print.mock.lastCall?.[0]
      .find((p: SyncRequest) => p.targetId === 'opencode')
      .changes.map((c: SyncChange) => c.key),
  ).toEqual(expect.arrayContaining(['mcp:echo', 'skill:guide']))
  ctx.values = {
    target: ['antigravity'],
    resource: ['plugin:pack/skill:guide'],
    json: true,
  }
  await handleSyncCommand([], ctx)
  // Standalone component delivery is independent of installed native plugins
  expect(
    print.mock.lastCall?.[0][0].changes.map((c: SyncChange) => c.key),
  ).toEqual(['skill:guide'])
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
  const localGuide = await file(
    '.gemini/config/skills/guide/SKILL.md',
    skillText('local'),
  )
  const initial = await service.run('preview-sync', skillScope)
  const code = process.exitCode
  try {
    const run: CliRun = async (action, body) => {
      if (action === 'apply-sync') await rm(localGuide, { force: true })
      return service.run(action, { ...body })
    }
    const ctx = cliContext(
      { target: ['antigravity'], apply: true, json: true },
      run,
    )
    await handleSyncCommand(['skill'], ctx)
    expect(ctx.print.mock.lastCall?.[0]).toMatchObject([
      {
        targetId: 'antigravity',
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
      handleSyncCommand(['antigravity', 'skill'], scripted),
    ).rejects.toThrow('过期')
  } finally {
    process.exitCode = code
  }
})
