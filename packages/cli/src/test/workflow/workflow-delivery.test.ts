import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fixture, writeSkill } from './workflow-fixture.js'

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
  const after = await service.run('overview')
  expect(after.initialized).toBe(true)
  expect(after.profiles).toEqual([])
  expect(after.drift).toEqual([])

  const syncPreview = await service.run('preview-sync', {
    targetId: 'claude',
    kinds: ['skill'],
  })
  expect(syncPreview.changes).toEqual([])
  expect(syncPreview.untracked?.map((u) => u.key).sort()).toEqual([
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
