import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createService } from '../../service/index.js'
import { installFixtureAgents } from '../installed-fixture.js'
import { fixture, writeSkill } from './workflow-fixture.js'

test('records installed agents across openings and remembers unselected items after import', async () => {
  const { home, service } = await fixture()
  const root = join(home, 'AgentWeave')
  const selected = await writeSkill(
    home,
    '.cursor/skills',
    'selected',
    'Original',
  )
  const unselected = await writeSkill(
    home,
    '.cursor/skills',
    'unselected',
    'Unselected',
  )
  await writeSkill(home, '.pi/agent/skills', 'leftover', 'Uninstalled')
  const open = await service.run('scan', { record: true })
  expect(open.targets?.some(({ id }) => id === 'pi')).toBe(false)
  expect(
    open.candidates.map(({ resource, localChange }) => [
      resource.id,
      localChange,
    ]),
  ).toEqual([
    ['selected', 'added'],
    ['unselected', 'added'],
  ])

  const reopened = createService({ home, root })
  expect((await reopened.run('overview')).initialized).toBe(false)
  expect(
    (await reopened.run('scan', { record: true })).candidates.every(
      ({ localChange }) => !localChange,
    ),
  ).toBe(true)

  await writeSkill(home, '.cursor/skills', 'selected', 'Changed while open')
  const beforeImport = await reopened.run('scan')
  expect(
    beforeImport.candidates.find(({ resource }) => resource.id === 'selected')
      ?.localChange,
  ).toBe('updated')
  const extra = await writeSkill(
    home,
    '.cursor/skills',
    'extra',
    'Also present at import',
  )
  const choice = beforeImport.candidates.find(
    ({ resource }) => resource.id === 'selected',
  )!
  await expect(
    reopened.run('import', { selections: [{ id: 'stale' }] }),
  ).rejects.toThrow('重新扫描')
  expect(
    (await reopened.run('scan')).candidates.find(
      ({ resource }) => resource.id === 'extra',
    )?.localChange,
  ).toBe('added')
  await reopened.run('import', { selections: [{ id: choice.id }] })
  expect(
    (await reopened.run('overview')).resources.map(({ id }) => id),
  ).toEqual(['selected'])
  const afterImport = await reopened.run('scan', { record: true })
  expect(afterImport.candidates.every(({ localChange }) => !localChange)).toBe(
    true,
  )
  expect(
    afterImport.candidates.find(({ resource }) => resource.id === 'extra')
      ?.status,
  ).toBe('new')

  await writeFile(unselected, 'Malformed skill')
  const invalid = await reopened.run('scan', { record: true })
  expect(
    invalid.issues.some(
      ({ targetId, kind }) => targetId === 'cursor' && kind === 'skill',
    ),
  ).toBe(true)
  expect(invalid.localChanges?.removed).toEqual([])
  await rm(unselected)
  await rm(extra)
  await rm(selected)
  const deleted = await reopened.run('scan', { record: true })
  expect(deleted.localChanges?.removed).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        resourceId: 'selected',
        key: 'skill:selected',
      }),
      {
        targetId: 'cursor',
        kind: 'skill',
        resourceId: 'unselected',
        name: 'unselected',
      },
      { targetId: 'cursor', kind: 'skill', resourceId: 'extra', name: 'extra' },
    ]),
  )
  expect(
    (await reopened.run('scan', { record: true })).localChanges?.removed,
  ).toEqual([])
})

test('keeps the snapshots of other and temporarily unavailable agents', async () => {
  const { home, service } = await fixture()
  await writeSkill(home, '.cursor/skills', 'cursor-item', 'Original')
  await writeSkill(home, '.claude/skills', 'claude-item', 'Original')
  await service.run('scan', { record: true })
  await writeSkill(home, '.claude/skills', 'claude-item', 'Edited')
  await service.run('scan', { record: true, targetIds: ['cursor'] })
  const executable = process.platform === 'win32' ? 'cursor.cmd' : 'cursor'
  await rm(join(home, '.local/bin', executable))
  const withoutCursor = await service.run('scan', { record: true })
  expect(withoutCursor.localChanges?.removed).toEqual([])
  expect(
    withoutCursor.candidates.find(
      ({ resource }) => resource.id === 'claude-item',
    )?.localChange,
  ).toBe('updated')
  expect(
    withoutCursor.candidates.some(({ targetId }) => targetId === 'cursor'),
  ).toBe(false)
  await installFixtureAgents(home, 'cursor')
  const withCursor = await service.run('scan', { record: true })
  expect(
    withCursor.candidates.find(({ resource }) => resource.id === 'cursor-item')
      ?.localChange,
  ).toBeUndefined()
})

test('ignores uninstalled agents and detects returning local edits, removals and converted packages', async () => {
  const { home, service } = await fixture()
  await writeSkill(home, '.pi/agent/skills', 'leftover', 'uninstalled agent')
  const local = await writeSkill(
    home,
    '.cursor/skills',
    'review',
    'current version',
  )
  const scan = await service.run('scan')
  expect(scan.candidates.some((c) => c.targetId === 'pi')).toBe(false)
  const candidate = scan.candidates.find((c) => c.resource.id === 'review')!
  await service.run('import', { selections: [{ id: candidate.id }] })
  await writeFile(
    local,
    (await readFile(local, 'utf8')).replace(
      'current version',
      'changed locally',
    ),
  )
  expect(
    (await service.run('scan')).candidates.find(
      (c) => c.resource.id === 'review',
    )?.status,
  ).toBe('conflict')
  await rm(local.replace(/SKILL\.md$/, ''), { recursive: true })
  expect((await service.run('scan')).missing).toContainEqual(
    expect.objectContaining({ targetId: 'cursor', key: 'skill:review' }),
  )
  await installFixtureAgents(home, 'antigravity')
  const pkg = join(home, '.cursor/plugins/local/native')
  await mkdir(join(pkg, '.cursor-plugin'), { recursive: true })
  await writeFile(join(pkg, '.cursor-plugin/plugin.json'), '{"name":"native"}')
  await writeSkill(
    home,
    '.cursor/plugins/local/native/skills',
    'bundled',
    'an original',
  )
  const source = (await service.run('scan')).candidates.find(
    (c) => c.resource.id === 'native',
  )!
  await service.run('import', { selections: [{ id: source.id }] })
  const options = { targetId: 'antigravity', kinds: ['plugin'] }
  const plan = await service.run('preview-sync', options)
  await service.run('apply-sync', { ...options, revision: plan.revision })
  expect(
    (await service.run('scan')).candidates.find(
      (c) =>
        (c.targetId === 'antigravity' || c.readers?.includes('antigravity')) &&
        c.resource.id === 'native',
    )?.status,
  ).toBe('same')
  const original = (await service.run('overview')).resources.find(
    (r) => r.id === 'native',
  )!
  expect(original.format).toBe('portable')
  expect(original.sourceFormat).toBe('cursor')
  expect(original.files).toHaveProperty(['plugin.json'])
})
