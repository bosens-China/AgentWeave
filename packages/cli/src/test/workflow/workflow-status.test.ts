import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import {
  suggestedLocalSelections,
  toggleLocalSelection,
} from '../../../../../apps/web/src/features/import/selection/import-selection.js'
import { fixture, writeSkill } from './workflow-fixture.js'

test.each(['skill', 'mcp', 'both', 'identical'])(
  'compares %s components supplied solely by two local plugins',
  async (difference) => {
    const { home, service } = await fixture()
    for (const name of ['docs-tools', 'review-tools']) {
      const folder = `.cursor/plugins/local/${name}`
      await mkdir(join(home, folder, '.cursor-plugin'), { recursive: true })
      await writeFile(
        join(home, folder, '.cursor-plugin/plugin.json'),
        JSON.stringify({ name }),
      )
      await writeSkill(
        home,
        `${folder}/skills`,
        'review',
        difference === 'skill' || difference === 'both' ? name : 'shared',
      )
      const command =
        difference === 'mcp' || difference === 'both' ? name : 'shared'
      await writeFile(
        join(home, folder, '.mcp.json'),
        JSON.stringify({ mcpServers: { docs: { command } } }),
      )
    }
    const { candidates } = await service.run('scan')
    expect(candidates.map((c) => c.resource.kind)).toEqual(['plugin', 'plugin'])
    const [first, second] = candidates
    const both = candidates.map((c) => ({ id: c.id }))
    if (difference === 'identical') {
      expect(
        candidates.every((c) => c.status === 'new' && !c.componentConflict),
      ).toBe(true)
      expect(suggestedLocalSelections(candidates)).toEqual(both)
      await service.run('import', { selections: both })
    } else {
      for (const [item, other] of [
        [first, second],
        [second, first],
      ]) {
        expect(item.status).toBe('conflict')
        expect(item.componentAlternatives).toEqual([other.id])
        const expected = []
        if (difference !== 'mcp')
          expected.push(`${other.resource.name}（Skill「review」）`)
        if (difference !== 'skill')
          expected.push(`${other.resource.name}（MCP「docs」）`)
        expect(item.componentConflict?.slice().sort()).toEqual(expected.sort())
      }
      expect(suggestedLocalSelections(candidates)).toEqual([])
      const chosen = toggleLocalSelection(
        second,
        candidates,
        [{ id: first.id }],
        true,
      )
      expect(chosen).toEqual([{ id: second.id }])
      await expect(service.run('import', { selections: both })).rejects.toThrow(
        '同名组件',
      )
      expect((await service.run('overview')).resources).toEqual([])
      await service.run('import', { selections: chosen })
    }
    await service.run('save-adapter', {
      adapter: {
        id: 'opencode',
        name: 'OpenCode',
        root: '~/.config/opencode',
        mcp: {
          path: '~/.config/opencode/opencode.json',
          key: 'mcp',
          format: 'jsonc',
          variant: 'opencode',
        },
      },
    })
    await mkdir(join(home, '.config/opencode'), { recursive: true })
    const plan = await service.run('preview-sync', {
      targetId: 'opencode',
      kinds: ['skill', 'mcp'],
    })
    expect(plan.changes.map((c) => c.key).sort()).toEqual([
      'mcp:docs',
      'skill:review',
    ])
  },
)

test('sync-status 返回所有已检测平台的资源分布状态（不依赖 profile 配置）', async () => {
  const { home, service } = await fixture()
  await writeSkill(home, '.claude/skills', 'review', 'v2')
  await writeSkill(home, '.agents/skills', 'review', 'v1')
  const { candidates } = await service.run('scan', { targetIds: ['claude'] })
  await service.run('import', {
    selections: candidates.map(({ id }) => ({ id })),
  })

  const statuses = await service.run('sync-status')
  const byTarget = new Map(statuses.map((item) => [item.targetId, item]))
  expect(byTarget.get('claude')?.statuses['skill:review']).toBe('synced')
  expect(byTarget.get('codex')?.statuses['skill:review']).toBe('outdated')
  expect(byTarget.get('cursor')?.statuses['skill:review']).toBe('outdated')
  expect(byTarget.get('antigravity')?.statuses['skill:review']).toBe('missing')
  expect(byTarget.get('claude')?.drift).toBeUndefined()

  await service.run('set-profile', { targetId: 'codex', kinds: ['skill'] })
  const afterProfile = await service.run('sync-status')
  const codex = afterProfile.find((item) => item.targetId === 'codex')
  expect(codex?.drift?.revision).toBeTruthy()
  expect(codex?.drift?.changes.map(({ action, key }) => [action, key])).toEqual(
    [['overwrite', 'skill:review']],
  )
})

test('sync-status 将跳过的资源标为 error 并附带原因，而非 synced', async () => {
  const { home, service } = await fixture()
  await service.run('create-resource', {
    kind: 'instructions',
    id: 'guide-a',
    name: 'guide-a',
    text: 'Rule A\n',
  })
  await service.run('create-resource', {
    kind: 'instructions',
    id: 'guide-b',
    name: 'guide-b',
    text: 'Rule B\n',
  })
  await service.run('create-resource', {
    kind: 'mcp',
    id: 'legacy-sse',
    name: 'legacy-sse',
    transport: 'sse',
    url: 'https://example.com/sse',
  })
  await service.run('create-resource', {
    kind: 'mcp',
    id: 'echo',
    name: 'echo',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'echo-mcp'],
  })
  await mkdir(join(home, '.cursor'), { recursive: true })
  await writeFile(join(home, '.cursor/mcp.json'), '{broken json')

  const statuses = await service.run('sync-status')
  const byTarget = new Map(statuses.map((item) => [item.targetId, item]))

  const codex = byTarget.get('codex')!
  expect(codex.statuses['instructions:guide-a']).toBe('error')
  expect(codex.statuses['instructions:guide-b']).toBe('error')
  expect(codex.errors?.['instructions:guide-a']).toContain(
    '只能使用一份指令文件',
  )
  expect(codex.statuses['mcp:legacy-sse']).toBe('error')
  expect(codex.errors?.['mcp:legacy-sse']).toBeTruthy()
  expect(codex.statuses['mcp:echo']).toBe('missing')

  const cursor = byTarget.get('cursor')!
  expect(cursor.statuses['mcp:echo']).toBe('error')
  expect(cursor.errors?.['mcp:echo'] ?? cursor.error).toBeTruthy()
})
