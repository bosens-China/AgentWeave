import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { pluginFromFiles } from '../../central/plugin/plugin.js'
import { fixture, writeSkill } from './workflow-fixture.js'

test('converts a Codex plugin and distributes one component without touching adjacent Skills', async () => {
  const { home, service } = await fixture()
  const skill =
    '---\nname: review\ndescription: A fixture\n---\nReview a diff.\n'
  const files = Object.fromEntries(
    Object.entries({
      '.codex-plugin/plugin.json': JSON.stringify({
        name: 'review-kit',
        version: '1.0.0',
      }),
      'skills/review/SKILL.md': skill,
      '.mcp.json': JSON.stringify({
        mcpServers: { docs: { url: 'https://example.org/mcp' } },
      }),
      'hooks/hooks.json': '{"hooks":{}}',
    }).map(([path, value]) => [path, Buffer.from(value).toString('base64')]),
  )
  const plugin = pluginFromFiles(files)
  expect(plugin?.components?.map(({ kind }) => kind).sort()).toEqual([
    'mcp',
    'skill',
  ])
  await service.run('save-resource', { resource: plugin })
  const whole = {
    targetId: 'cursor',
    kinds: ['plugin'],
    keys: ['plugin:review-kit'],
  }
  const plan = await service.run('preview-sync', whole)
  expect(plan.changes.map(({ action, key }) => [action, key])).toEqual([
    ['add', 'plugin:review-kit'],
  ])
  expect(plan.warnings.join(' ')).toContain('hooks')
  await service.run('apply-sync', { ...whole, revision: plan.revision })
  const installed = join(home, '.cursor/plugins/local/review-kit')
  expect(
    JSON.parse(
      await readFile(join(installed, '.cursor-plugin/plugin.json'), 'utf8'),
    ).name,
  ).toBe('review-kit')
  expect(
    await readFile(join(installed, 'skills/review/SKILL.md'), 'utf8'),
  ).toBe(skill)

  const unrelated = await writeSkill(
    home,
    '.claude/skills',
    'private',
    'Local Skill',
  )
  const single = {
    targetId: 'claude',
    kinds: ['skill'],
    keys: ['plugin:review-kit/skill:review'],
  }
  const components = await service.run('preview-sync', single)
  expect(components.changes.map(({ action, key }) => [action, key])).toEqual([
    ['add', 'skill:review'],
  ])
  await service.run('apply-sync', {
    ...single,
    revision: components.revision,
  })
  expect(
    await readFile(join(home, '.claude/skills/review/SKILL.md'), 'utf8'),
  ).toBe(skill)
  expect(await readFile(unrelated, 'utf8')).toContain('Local Skill')
})
