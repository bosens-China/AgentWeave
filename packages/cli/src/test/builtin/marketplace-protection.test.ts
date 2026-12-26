import { join } from 'node:path'
import { expect, test } from 'vitest'
import { suggestedLocalSelections } from '@agentweave/protocol'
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
  expect(plan.untracked).toContainEqual(
    expect.objectContaining({ kind: 'plugin', key: 'plugin:helper' }),
  )
  expect(plan.untracked?.some((u) => u.key === 'plugin:guard')).toBe(false)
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

test('recognizes Codex builtin marketplaces registered with Windows verbatim \\\\?\\ prefix', async () => {
  const bundledMarket = join(codex, '.tmp/bundled-marketplaces/openai-bundled')
  await file(
    join(bundledMarket, '.agents/plugins/marketplace.json'),
    JSON.stringify({
      name: 'openai-bundled',
      plugins: [
        {
          name: 'browser',
          source: { source: 'local', path: './plugins/browser' },
        },
      ],
    }),
  )
  await file(
    join(bundledMarket, 'plugins/browser', manifest),
    JSON.stringify({ name: 'browser', version: '26.1212.42035' }),
  )
  await file(
    join(codex, 'plugins/cache/openai-bundled/browser/1', manifest),
    JSON.stringify({ name: 'browser', version: '26.1212.42035' }),
  )
  const verbatimSource =
    process.platform === 'win32' ? `\\\\?\\${bundledMarket}` : bundledMarket
  await file(
    join(codex, 'config.toml'),
    `[marketplaces.openai-bundled]\nsource_type="local"\nsource=${JSON.stringify(verbatimSource)}\n` +
      `[plugins."browser@openai-bundled"]\nenabled=true\n`,
  )
  const scan = await service.run('scan', { targetIds: ['codex'] })
  const browser = scan.candidates.find((c) => c.resource.id === 'browser')!
  expect(browser.builtin).toBe(true)
  expect(suggestedLocalSelections(scan.candidates)).toEqual([])
})
