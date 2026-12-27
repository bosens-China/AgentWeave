import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fixture, writeSkill } from './workflow-fixture.js'

test('previews and distributes only the npm bundle and keeps a durable runtime', async () => {
  const { home, service } = await fixture()
  const from = join(home, '_npx/fixture/node_modules/agentweave-example-bundle')
  await cp(
    new URL('../../../../../examples/npm-bundle/', import.meta.url),
    from,
    {
      recursive: true,
    },
  )
  const unrelated = await writeSkill(
    home,
    '.claude/skills',
    'existing',
    'Unrelated content',
  )
  const scope = { from, targetId: 'claude' }
  expect(await service.run('capabilities')).toMatchObject({
    apiVersions: [1],
    features: ['distribute-npm-bundle'],
  })
  const first = await service.run('preview-bundle', scope)
  expect(first).toMatchObject({
    packageName: 'agentweave-example-bundle',
    packageVersion: '0.1.0',
    resourceCount: 2,
  })
  expect(first.changes).toHaveLength(2)
  expect((await service.run('overview')).resources).toEqual([])
  await writeFile(join(from, 'revision.txt'), 'New contents')
  await expect(
    service.run('apply-bundle', { ...scope, revision: first.revision }),
  ).rejects.toThrow('重新预览')
  const second = await service.run('preview-bundle', scope)
  await service.run('apply-bundle', { ...scope, revision: second.revision })
  expect(await readFile(unrelated, 'utf8')).toContain('Unrelated')
  expect(
    (await service.run('overview')).resources.every(({ tags }) =>
      tags?.includes('npm:agentweave-example-bundle@0.1.0'),
    ),
  ).toBe(true)
  expect((await service.run('preview-bundle', scope)).changes).toEqual([])
  const config = JSON.parse(await readFile(join(home, '.claude.json'), 'utf8'))
    .mcpServers['agentweave-example-echo']
  expect(config.args[0]).toContain(join('AgentWeave', 'npm-runtimes'))
  await rm(from, { recursive: true })
  const echo = execFileSync(config.command, config.args, {
    input:
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'echo', arguments: { text: 'hello' } },
      }) + '\n',
    encoding: 'utf8',
  })
  expect(JSON.parse(echo).result.content[0].text).toBe('hello')
})

test('consents to import, distributes a copy, and previews explicit deletion', async () => {
  const { home, service } = await fixture()
  await mkdir(join(home, '.codex'))
  const original = await writeSkill(
    home,
    '.agents/skills',
    'review',
    'Central version',
  )
  const extra = await writeSkill(
    home,
    '.claude/skills',
    'private',
    'Locally installed',
  )

  const before = await service.run('overview')
  expect(before.targets.every((t) => t.detected)).toBe(true)
  expect(before.targets.some((t) => t.id === 'pi')).toBe(false)
  expect(before.initialized).toBe(false)
  expect(before.resources).toEqual([])

  const { candidates } = await service.run('scan', { targetIds: ['codex'] })
  expect(candidates).toHaveLength(1)
  await service.run('import', {
    targetIds: ['codex'],
    selections: [{ id: candidates[0].id }],
  })
  await service.run('set-profile', { targetId: 'claude', kinds: ['skill'] })

  const individual = {
    targetId: 'claude',
    kinds: ['skill'],
    keys: ['skill:review'],
  }
  const itemPlan = await service.run('preview-sync', individual)
  expect(itemPlan.changes.map(({ action, key }) => [action, key])).toEqual([
    ['add', 'skill:review'],
  ])
  await service.run('apply-sync', {
    ...individual,
    revision: itemPlan.revision,
  })
  const distributed = join(home, '.claude/skills/review/SKILL.md')
  expect(await readFile(distributed, 'utf8')).toBe(
    await readFile(original, 'utf8'),
  )

  await service.run('delete-resource', { key: 'skill:review' })
  expect(await readFile(distributed, 'utf8')).toContain('Central version')
  const deferred = await service.run('overview', { checkDrift: false })
  expect(deferred.profiles).toContainEqual({
    targetId: 'claude',
    kinds: ['skill'],
  })
  expect(deferred.drift).toEqual([])
  const after = await service.run('overview')
  expect(after.initialized).toBe(true)
  expect(after.drift[0].changes).toEqual([])
  expect(after.drift[0].untracked?.map((u) => u.key).sort()).toEqual([
    'skill:private',
    'skill:review',
  ])
  const prunePlan = await service.run('preview-prune', {
    targetIds: ['claude'],
    kinds: ['skill'],
  })
  expect(prunePlan.items.map((i) => i.key).sort()).toEqual([
    'skill:private',
    'skill:review',
  ])
  await writeFile(extra, 'Edited after preview\n')
  await service.run('apply-prune', {
    targetIds: ['claude'],
    kinds: ['skill'],
    revision: prunePlan.revision,
  })
  await expect(readFile(distributed)).rejects.toMatchObject({
    code: 'ENOENT',
  })
  expect(await readFile(original, 'utf8')).toContain('Central version')
})

test('按打开时的资源版本保存，拒绝过期草稿并保留仓库内容', async () => {
  const { service } = await fixture()
  await service.run('create-resource', {
    kind: 'instructions',
    id: 'rules',
    text: '初稿',
  })
  const {
    resources: [original],
    resourceRevisions,
  } = await service.run('overview')
  const key = 'instructions:rules'
  const revision = resourceRevisions[key]
  expect(revision).toEqual(expect.any(String))
  const latest = await service.run('save-resource', {
    resource: { ...original, tags: ['已复核'] },
    replace: true,
    revision,
  })
  const stale = {
    resource: { ...original, text: '另一份草稿' },
    replace: true,
    revision,
  }
  const conflict = '资源已被其他操作更新，请重新运行 agentweave show'
  await expect(service.run('save-resource', stale)).rejects.toThrow(conflict)
  const after = await service.run('overview')
  expect(after.resources).toEqual([latest])
  expect(after.resourceRevisions[key]).not.toBe(revision)
  await service.run('delete-resource', { key })
  await expect(service.run('save-resource', stale)).rejects.toThrow(conflict)
  expect((await service.run('overview')).resources).toEqual([])
})
