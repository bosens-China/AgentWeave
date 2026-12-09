import { join } from 'node:path'
import { expect, test } from 'vitest'
import { suggestedLocalSelections } from '../../../../../apps/web/src/features/import/selection/import-selection.js'
import { previewSync } from '../../adapters/index.js'
import { home, codex, service, manifest, file } from './fixture.js'

test('recognizes Claude builtin IDs only in actual local install records', async () => {
  const root = join(home, '.claude')
  const plugins = Object.fromEntries(
    ['guard@builtin', 'helper@claude-plugins-official'].map((id) => [
      id,
      [{ scope: 'user', installPath: join(root, 'plugins/cache', id) }],
    ]),
  )
  for (const [id, [record]] of Object.entries(plugins))
    await file(
      join(record.installPath, '.claude-plugin/plugin.json'),
      JSON.stringify({ name: id.split('@')[0] }),
    )
  await file(
    join(root, 'plugins/installed_plugins.json'),
    JSON.stringify({ plugins }),
  )
  const { candidates } = await service.run('scan', { targetIds: ['claude'] })
  expect(candidates.filter((c) => c.builtin).map((c) => c.resource.id)).toEqual(
    ['guard'],
  )
  const plan = await previewSync({
    home,
    targetId: 'claude',
    kinds: ['plugin'],
    resources: [],
  })
  expect(plan.changes).toEqual([])
  expect(plan.warnings.join(' ')).toContain('helper')
})

test('recognizes Codex openai-primary-runtime plugins as verified builtins', async () => {
  const runtimeMarket = join(
    home,
    '.cache/codex-runtimes/codex-primary-runtime/plugins/openai-primary-runtime',
  )
  await file(
    join(runtimeMarket, '.agents/plugins/marketplace.json'),
    JSON.stringify({
      name: 'openai-primary-runtime',
      plugins: [
        {
          name: 'documents',
          source: { source: 'local', path: './plugins/documents' },
        },
      ],
    }),
  )
  await file(
    join(runtimeMarket, 'plugins/documents', manifest),
    JSON.stringify({ name: 'documents', version: '26.1123.11515' }),
  )
  await file(
    join(codex, 'plugins/cache/openai-primary-runtime/documents/1', manifest),
    JSON.stringify({ name: 'documents', version: '26.1123.11515' }),
  )
  await file(
    join(codex, 'config.toml'),
    `[marketplaces.openai-primary-runtime]\nsource_type="local"\nsource=${JSON.stringify(runtimeMarket)}\n` +
      `[plugins."documents@openai-primary-runtime"]\nenabled=true\n` +
      `[plugins."notes@openai-curated-remote"]\nenabled=true\n`,
  )
  const scan = await service.run('scan', { targetIds: ['codex'] })
  const docs = scan.candidates.find((c) => c.resource.id === 'documents')!
  const notes = scan.candidates.find((c) => c.resource.id === 'notes')!
  expect(docs.builtin).toBe(true)
  expect(notes.builtin).toBeUndefined()
  expect(suggestedLocalSelections(scan.candidates)).toEqual([{ id: notes.id }])
})
