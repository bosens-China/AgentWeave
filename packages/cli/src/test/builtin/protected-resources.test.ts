import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { suggestedLocalSelections } from '@agentweave/protocol'
import { previewPrune } from '../../adapters/prune/index.js'
import { previewSync } from '../../adapters/index.js'
import {
  home,
  codex,
  bundle,
  service,
  skill,
  manifest,
  browserManifest,
  file,
  registry,
  computerUseCommand,
  installBuiltinComputerUse,
} from './fixture.js'

test('recognizes and protects the bundled computer-use MCP without deleting its central copy', async () => {
  await installBuiltinComputerUse()
  const scan = await service.run('scan', { targetIds: ['codex'] })
  const builtin = scan.candidates.find(
    (item) =>
      item.resource.kind === 'mcp' && item.resource.id === 'computer-use',
  )!
  expect(builtin.builtin).toBe(true)
  expect(suggestedLocalSelections(scan.candidates)).not.toContainEqual({
    id: builtin.id,
  })
  expect(
    await service.run('read-scan-source', { id: builtin.id }),
  ).toMatchObject({ readOnly: true })
  await service.run('import', { selections: [{ id: builtin.id }] })
  expect(
    await readFile(join(home, 'central/store/mcp.json'), 'utf8'),
  ).toContain(computerUseCommand)
  expect(
    (await service.run('overview', { checkDrift: false })).resources.some(
      (resource) => resource.kind === 'mcp' && resource.id === 'computer-use',
    ),
  ).toBe(false)
  const statuses = await service.run('sync-status')
  expect(
    statuses.find((target) => target.targetId === 'claude')?.statuses[
      'mcp:computer-use'
    ],
  ).toBeUndefined()
  await file(
    join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: { 'computer-use': { command: 'user-tool' } },
    }),
  )
  await service.run('save-resource', {
    resource: {
      kind: 'mcp',
      id: 'other',
      name: 'other',
      config: { command: 'other-tool' },
    },
  })
  for (const targetId of ['codex', 'claude']) {
    const plan = await service.run('preview-sync', { targetId, kinds: ['mcp'] })
    expect(
      plan.changes.filter((change) => change.key === 'mcp:computer-use'),
    ).toEqual([])
    expect(plan.changes).toContainEqual(
      expect.objectContaining({ key: 'mcp:other', action: 'add' }),
    )
    await service.run('apply-sync', {
      targetId,
      kinds: ['mcp'],
      revision: plan.revision,
    })
  }
  expect(await readFile(join(codex, 'config.toml'), 'utf8')).toContain(
    computerUseCommand,
  )
  expect(
    JSON.parse(await readFile(join(home, '.claude.json'), 'utf8')).mcpServers[
      'computer-use'
    ].command,
  ).toBe('user-tool')
})

test('does not hide an unrelated same-name MCP or trust an unverified bundled marketplace', async () => {
  await installBuiltinComputerUse()
  await file(
    join(codex, 'config.toml'),
    `[marketplaces.openai-bundled]\nsource_type="local"\nsource=${JSON.stringify(join(home, 'other-market'))}\n` +
      `[plugins."computer-use@openai-bundled"]\nenabled=true\n` +
      `[mcp_servers.computer-use]\ncommand=${JSON.stringify(computerUseCommand)}\nargs=["mcp"]\nenabled=false\n`,
  )
  let scan = await service.run('scan', { targetIds: ['codex'] })
  let item = scan.candidates.find(
    (c) => c.resource.kind === 'mcp' && c.resource.id === 'computer-use',
  )!
  expect(item.builtin).toBeUndefined()
  await installBuiltinComputerUse()
  await file(
    join(codex, 'config.toml'),
    (await readFile(join(codex, 'config.toml'), 'utf8')).replace(
      computerUseCommand,
      'user-tool',
    ),
  )
  scan = await service.run('scan', { targetIds: ['codex'] })
  item = scan.candidates.find(
    (c) => c.resource.kind === 'mcp' && c.resource.id === 'computer-use',
  )!
  expect(item.builtin).toBeUndefined()
  await service.run('import', { selections: [{ id: item.id }] })
  expect(
    (await service.run('overview', { checkDrift: false })).resources.some(
      (resource) => resource.kind === 'mcp' && resource.id === 'computer-use',
    ),
  ).toBe(true)
})

test('preserves the verified built-in when the central repository has a different same-name MCP', async () => {
  await installBuiltinComputerUse()
  await service.run('save-resource', {
    resource: {
      kind: 'mcp',
      id: 'computer-use',
      name: 'computer-use',
      config: { command: 'user-tool' },
    },
  })
  const overview = await service.run('overview', { checkDrift: false })
  expect(overview.resources.some((item) => item.id === 'computer-use')).toBe(
    true,
  )
  const plan = await service.run('preview-sync', {
    targetId: 'codex',
    kinds: ['mcp'],
  })
  expect(
    plan.changes.filter((change) => change.key === 'mcp:computer-use'),
  ).toEqual([])
  expect(plan.warnings.join(' ')).toContain('同名内置 MCP')
  const claude = await service.run('preview-sync', {
    targetId: 'claude',
    kinds: ['mcp'],
  })
  expect(claude.changes).toContainEqual(
    expect.objectContaining({ key: 'mcp:computer-use', action: 'add' }),
  )
})

test('offers a verified builtin as an explicit read-only import and protects its native installation', async () => {
  const scan = await service.run('scan')
  expect(scan.issues).toEqual([])
  const builtin = scan.candidates.find((c) => c.resource.id === 'browser')!
  const personal = scan.candidates.find((c) => c.resource.id === 'notes')!
  expect(builtin.builtin).toBe(true)
  expect(personal.builtin).toBeUndefined()
  expect(suggestedLocalSelections(scan.candidates)).toEqual([
    { id: personal.id },
  ])
  const path = 'skills/review/SKILL.md'
  const read = await service.run('read-scan-source', { id: builtin.id, path })
  expect(read).toMatchObject({ readOnly: true, content: skill })
  await expect(
    service.run('save-scan-source', {
      id: builtin.id,
      path,
      revision: read.revision,
      content: 'changed',
    }),
  ).rejects.toThrow('只供查看')
  const mirror = await previewSync({
    home,
    targetId: 'codex',
    kinds: ['plugin'],
    resources: [],
  })
  const status = (await service.run('sync-status')).find(
    (target) => target.targetId === 'codex',
  )!
  expect(status.protected).toMatchObject([
    { key: 'plugin:browser', management: 'builtin', reason: 'protected' },
  ])
  expect(status.extras).toEqual([])
  expect(mirror.changes).toEqual([])
  expect(mirror.untracked).toContainEqual(
    expect.objectContaining({ kind: 'plugin', key: 'plugin:notes' }),
  )
  expect(mirror.untracked?.some((u) => u.key === 'plugin:browser')).toBe(false)
  await service.run('import', { selections: [{ id: builtin.id }] })
  const [copy] = (await service.run('overview')).resources
  expect(copy.tags).toContain('内置')
  expect(
    await readFile(join(home, 'central/store/plugins/browser', path), 'utf8'),
  ).toBe(skill)
  const modified = { ...copy, files: { ...copy.files, 'README.md': 'YQ==' } }
  const plan = await previewSync({
    home,
    targetId: 'codex',
    kinds: ['plugin'],
    keys: ['plugin:browser'],
    resources: [modified],
  })
  expect(plan.changes).toEqual([])
  expect(plan.warnings.join(' ')).toContain('内置')
  const other = await previewSync({
    home,
    targetId: 'cursor',
    kinds: ['plugin'],
    resources: [modified],
  })
  expect(other.changes.map((c) => c.action)).toEqual(['add'])
})

test('does not classify a user marketplace with the bundled name as built in', async () => {
  await registry(join(home, 'my-marketplace'))
  await file(
    join(
      codex,
      'plugins/cache/openai-bundled/browser/1/skills/review/SKILL.md',
    ),
    skill,
  )
  const scan = await service.run('scan')
  expect(scan.candidates.filter((c) => c.builtin)).toEqual([])
  const plan = await previewSync({
    home,
    targetId: 'codex',
    kinds: ['plugin'],
    resources: [],
  })
  expect(plan.notices?.some((n) => n.reason === 'protected')).toBe(false)
  expect(plan.changes).toEqual([])
})

test('preserves unverified installs and refuses to substitute a different shipped version', async () => {
  await file(
    join(bundle, 'plugins/browser', manifest),
    browserManifest.replace('"1"', '"2"'),
  )
  const scan = await service.run('scan')
  const issue = scan.issues.find((i) => i.builtin)!
  expect(issue.reason).toContain('SKILL.md')
  expect(
    (await service.run('read-scan-source', { id: issue.id, path: manifest }))
      .readOnly,
  ).toBe(true)
  await rm(join(bundle, '.agents/plugins/marketplace.json'))
  const plan = await previewSync({
    home,
    targetId: 'codex',
    kinds: ['plugin'],
    resources: [],
  })
  expect(plan.changes.map((c) => c.key)).not.toContain('plugin:browser')
  expect(plan.notices).toContainEqual(
    expect.objectContaining({
      key: 'plugin:browser',
      management: 'unverified-bundle',
      reason: 'protected',
    }),
  )
  const prunePlan = await previewPrune({
    home,
    targetIds: ['codex'],
    kinds: ['plugin'],
    resources: [],
  })
  expect(prunePlan.items.map((i) => i.key)).not.toContain('plugin:browser')
  expect(prunePlan.skipped).toContainEqual(
    expect.objectContaining({
      key: 'plugin:browser',
      reason: 'unverified-bundle',
    }),
  )
})

test('never deletes cross-platform builtin node_repl MCP on Cursor during sync or prune', async () => {
  await file(
    join(home, '.cursor/mcp.json'),
    JSON.stringify(
      {
        mcpServers: {
          node_repl: {
            command:
              '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl',
          },
          user_mcp: {
            url: 'https://user.example.test/mcp',
          },
        },
      },
      null,
      2,
    ),
  )
  const plan = await previewSync({
    home,
    targetId: 'cursor',
    kinds: ['mcp'],
    resources: [],
  })
  expect(plan.changes).toEqual([])
  expect(plan.untracked?.map((u) => u.key)).toEqual(['mcp:user_mcp'])

  const prunePlan = await previewPrune({
    home,
    targetIds: ['cursor'],
    kinds: ['mcp'],
    resources: [],
  })
  expect(prunePlan.items.map((i) => i.key)).toEqual(['mcp:user_mcp'])
  expect(prunePlan.skipped).toContainEqual(
    expect.objectContaining({ key: 'mcp:node_repl', reason: 'builtin' }),
  )
})
