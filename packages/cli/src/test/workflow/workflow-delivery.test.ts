import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { startServer } from '../../server.js'
import {
  connectSocket,
  fixture,
  nextFrame,
  rpc,
  writeSkill,
} from './workflow-fixture.js'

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
  expect(after.drift[0].sharedCleanupPaths).toHaveLength(2)
  const scope = { targetId: 'claude', kinds: ['skill'], cleanShared: true }
  const confirmed = await service.run('preview-sync', scope)
  expect(confirmed.changes.map((c) => c.key).sort()).toEqual([
    'skill:private',
    'skill:review',
  ])
  await writeFile(extra, 'Edited after preview\n')
  await expect(
    service.run('apply-sync', {
      ...scope,
      revision: confirmed.revision,
    }),
  ).rejects.toThrow()
  expect(await readFile(extra, 'utf8')).toContain('Edited after preview')
  const fresh = await service.run('preview-sync', scope)
  await service.run('apply-sync', { ...scope, revision: fresh.revision })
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
  const conflict = '资源已被其他操作更新，请重新打开后再保存'
  await expect(service.run('save-resource', stale)).rejects.toThrow(conflict)
  const after = await service.run('overview')
  expect(after.resources).toEqual([latest])
  expect(after.resourceRevisions[key]).not.toBe(revision)
  await service.run('delete-resource', { key })
  await expect(service.run('save-resource', stale)).rejects.toThrow(conflict)
  expect((await service.run('overview')).resources).toEqual([])
})

test('直接访问带尾斜杠的页面返回 SPA，静态资源和未知路径独立处理', async () => {
  const { service, home } = await fixture()
  const uiRoot = join(home, 'ui')
  const index = '<!doctype html><title>AgentWeave</title>'
  await mkdir(join(uiRoot, 'assets'), { recursive: true })
  await writeFile(join(uiRoot, 'index.html'), index)
  await writeFile(join(uiRoot, 'assets/app.js'), 'export {}')
  const { server, url } = await startServer(service, { port: 0, uiRoot })
  try {
    for (const path of [
      '/plugins',
      '/plugins/',
      '/resources/',
      '/local/',
      '/agents/',
      '/github/',
    ]) {
      const response = await fetch(`${url}${path}`)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(index)
    }
    const asset = await fetch(`${url}/assets/app.js`)
    expect(asset.status).toBe(200)
    expect(await asset.text()).toBe('export {}')
    expect((await fetch(`${url}/nope/`)).status).toBe(404)
  } finally {
    await new Promise((done) => server.close(done))
  }
})

test('uses a local WebSocket for concurrent commands and CLI change notifications', async () => {
  const { service, home } = await fixture()
  const { server, url } = await startServer(service, { port: 0 })
  const socket = await connectSocket(url)
  try {
    await expect(connectSocket(url, '')).rejects.toThrow('403')
    await expect(connectSocket(url, 'https://example.com')).rejects.toThrow(
      '403',
    )
    await expect(connectSocket(url, url, '/other')).rejects.toThrow('403')
    expect((await fetch(url + '/api/import', { method: 'POST' })).status).toBe(
      405,
    )
    const [ok, failed] = await Promise.all([
      rpc(socket, 'one', 'capabilities'),
      rpc(socket, 'two', 'unknown'),
    ])
    expect(ok).toMatchObject({
      id: 'one',
      result: { version: expect.any(String) },
    })
    expect(failed).toMatchObject({ id: 'two', error: expect.any(String) })
    // The CLI is a separate process with no connection to this server.
    const changed = nextFrame(
      socket,
      (frame) => 'event' in frame && frame.event === 'workspace-changed',
    )
    execFileSync(
      fileURLToPath(
        new URL('../../../../../node_modules/.bin/tsx', import.meta.url),
      ),
      [
        fileURLToPath(new URL('../../cli.ts', import.meta.url)),
        '--root',
        join(home, 'AgentWeave'),
        'init',
        '--skip',
      ],
      { env: { ...process.env, HOME: home, USERPROFILE: home } },
    )
    await changed
    expect(
      await rpc(socket, 'three', 'overview', { checkDrift: false }),
    ).toMatchObject({ result: { initialized: true } })
    const closed = once(socket, 'close')
    socket.send('{')
    expect((await closed)[0]).toBe(1007)
  } finally {
    socket.terminate()
    await new Promise((done) => server.close(done))
  }
})
