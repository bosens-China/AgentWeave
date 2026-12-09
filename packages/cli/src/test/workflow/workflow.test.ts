import type { Resource } from '@agentweave/protocol'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { readNpmBundle } from '../../central/npm-bundle.js'
import { startServer } from '../../server.js'
import { connectSocket, fixture, rpc, writeSkill } from './workflow-fixture.js'

test('imports only checked resources', async () => {
  const { home, service } = await fixture()
  await writeSkill(home, '.cursor/skills', 'checked', 'Checked')
  await writeSkill(home, '.cursor/skills', 'unchecked', 'Unchecked')
  const scan = await service.run('scan', { targetIds: ['cursor'] })
  const checked = scan.candidates.find(
    (item) => item.resource.id === 'checked',
  )!
  const result = await service.run('import', {
    targetIds: ['cursor'],
    selections: [{ id: checked.id }],
  })
  expect(result.map((item) => item.id)).toEqual(['checked'])
  expect(
    (await service.run('overview')).resources.map((item) => item.id),
  ).toEqual(['checked'])
})

test('imports the edited shared skill when the same agent also has a private copy', async () => {
  const { home, service } = await fixture()
  const privateFile = await writeSkill(
    home,
    '.cursor/skills',
    'sample',
    'Private',
  )
  await writeSkill(home, '.agents/skills', 'sample', 'Shared')
  const scan = await service.run('scan', { targetIds: ['cursor'] })
  const shared = scan.candidates.find(({ resource }) =>
    Buffer.from(resource.files!['SKILL.md'], 'base64')
      .toString()
      .includes('Shared'),
  )!
  const source = await service.run('read-scan-source', { id: shared.id })
  const edited = source.content.replace('Shared', 'Updated shared copy')
  const next = await service.run('save-scan-source', {
    id: shared.id,
    revision: source.revision,
    content: edited,
  })
  expect(next.updatedId).toBeDefined()
  const [imported] = await service.run('import', {
    selections: [{ id: next.updatedId }],
  })
  expect(Buffer.from(imported.files!['SKILL.md'], 'base64').toString()).toBe(
    edited,
  )
  expect(await readFile(privateFile, 'utf8')).toContain('Private')
})

test('scans and imports a local plugin larger than 32 MiB', async () => {
  const { home, service } = await fixture()
  const plugin = join(home, '.cursor/plugins/local/large')
  await mkdir(join(plugin, '.cursor-plugin'), { recursive: true })
  await writeFile(
    join(plugin, '.cursor-plugin/plugin.json'),
    JSON.stringify({ name: 'large' }),
  )
  await writeFile(join(plugin, 'large.bin'), Buffer.alloc(33 * 1024 * 1024))
  await writeSkill(home, '.cursor/plugins/local/large/skills', 'valid', 'Body')
  await writeFile(
    join(plugin, 'package.json'),
    JSON.stringify({ name: 'large', version: '1.0.0' }),
  )
  expect(
    (await readNpmBundle(plugin, join(home, 'AgentWeave'))).candidates.length,
  ).toBeGreaterThan(0)
  const scan = await service.run('scan', { targetIds: ['cursor'] })
  const candidate = scan.candidates.find((item) => item.resource.id === 'large')
  expect(candidate).toBeDefined()
  const imported = await service.run('import', {
    targetIds: ['cursor'],
    selections: [{ id: candidate!.id }],
  })
  expect(imported[0].id).toBe('large')
  expect(
    Buffer.from(imported[0].files!['large.bin'], 'base64').byteLength,
  ).toBe(33 * 1024 * 1024)
  const { server, url } = await startServer(service, { port: 0 })
  const socket = await connectSocket(url)
  try {
    const { resourceRevisions } = await service.run('overview', {
      checkDrift: false,
    })
    const response = await rpc(socket, 'save', 'save-resource', {
      resource: imported[0],
      replace: true,
      revision: resourceRevisions['plugin:large'],
    })
    expect(response).toMatchObject({ result: { id: 'large' } })
  } finally {
    socket.terminate()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
}, 30000)

test('rebuilds plugin components from edited files and rejects stale saves', async () => {
  const { service } = await fixture()
  const encode = (text: string) => Buffer.from(text).toString('base64')
  const plugin: Resource = {
    kind: 'plugin',
    format: 'codex',
    id: 'pack',
    name: 'pack',
    files: {
      '.codex-plugin/plugin.json': encode(
        '{"name":"pack","skills":"./skills"}',
      ),
      'skills/guide/SKILL.md': encode(
        '---\nname: guide\ndescription: original\n---\nold\n',
      ),
    },
  }
  const original = await service.run('save-resource', {
    resource: plugin,
    fromFile: true,
  })
  const { resourceRevisions } = await service.run('overview', {
    checkDrift: false,
  })
  const revision = resourceRevisions['plugin:pack']
  const file = encode('---\nname: guide\ndescription: edited\n---\nnew\n')
  const update = {
    resource: {
      ...original,
      files: { ...original.files, 'skills/guide/SKILL.md': file },
    },
    fromFile: true,
    replace: true,
    revision,
  }
  const result = await service.run('save-resource', update)
  expect(result.components?.[0].files?.['SKILL.md']).toBe(file)
  await expect(service.run('save-resource', update)).rejects.toThrow(
    '其他操作更新',
  )
})

test('edits an invalid scanned skill and rescans it without overwriting external changes', async () => {
  const { home, service } = await fixture()
  const file = await writeSkill(home, '.cursor/skills', 'repair-me', 'Body')
  await writeFile(file, '---\nname: repair-me\n---\nBody\n')
  const first = await service.run('scan', {})
  const issue = first.issues.find((item) => item.name === 'repair-me')
  expect(issue).toMatchObject({
    targetId: 'cursor',
    kind: 'skill',
    editable: true,
  })
  const source = await service.run('read-scan-source', { id: issue!.id })
  await writeFile(file, 'changed externally')
  await expect(
    service.run('save-scan-source', {
      id: issue!.id,
      revision: source.revision,
      content: 'replacement',
    }),
  ).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe('changed externally')
  await writeFile(file, source.content)
  const refreshed = await service.run('scan', {})
  const current = refreshed.issues.find((item) => item.name === 'repair-me')!
  const editable = await service.run('read-scan-source', { id: current.id })
  const content = '---\nname: repair-me\ndescription: Fixed\n---\nBody\n'
  const result = await service.run('save-scan-source', {
    id: current.id,
    revision: editable.revision,
    content,
  })
  expect(await readFile(file, 'utf8')).toBe(content)
  expect(result.issues.some((item) => item.name === 'repair-me')).toBe(false)
  expect(
    result.candidates.some((item) => item.resource.id === 'repair-me'),
  ).toBe(true)
})

test('reports malformed local files and offers only validated import candidates', async () => {
  const { home, service } = await fixture()
  await writeSkill(home, '.cursor/skills', 'valid-skill', 'Valid skill')
  const badDir = join(home, '.cursor/skills/invalid-skill')
  const plugin = join(home, '.cursor/plugins/local/broken/.cursor-plugin')
  await Promise.all(
    [badDir, plugin, join(home, '.claude')].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  )
  await Promise.all([
    writeFile(
      join(badDir, 'SKILL.md'),
      '---\nname: invalid-skill\n---\nNo description',
    ),
    writeFile(
      join(plugin, 'plugin.json'),
      JSON.stringify({ name: 'broken', mcpServers: './absent.json' }),
    ),
    writeFile(join(home, '.claude/CLAUDE.md'), Buffer.from([0xff])),
    writeFile(
      join(home, '.cursor/mcp.json'),
      JSON.stringify({
        mcpServers: {
          broken: { url: 'ftp://example.test' },
          good: { url: 'https://example.test/mcp' },
        },
      }),
    ),
  ])
  const targetIds = ['cursor', 'claude']
  const { candidates, warnings, issues } = await service.run('scan', {
    targetIds,
  })
  expect(issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'plugin', name: 'broken' }),
      expect.objectContaining({
        kind: 'mcp',
        name: 'broken',
        reason: expect.stringContaining('HTTP(S)'),
      }),
    ]),
  )
  expect(candidates.map(({ resource }) => resource.id)).toEqual([
    'good',
    'valid-skill',
  ])
  expect(warnings).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/invalid-skill.*description/),
      expect.stringMatching(/broken.*HTTP\(S\)/),
      expect.stringMatching(/broken.*absent\.json/),
      expect.stringMatching(/CLAUDE\.md.*UTF-8/),
    ]),
  )
  const imported = await service.run('import', {
    targetIds,
    selections: candidates.map(({ id }) => ({ id })),
  })
  expect(imported).toHaveLength(2)
})

test('shows the underlying plugin validation reason without its file path', async () => {
  const { home, service } = await fixture()
  const plugin = join(home, '.cursor/plugins/local/contains-invalid')
  await mkdir(join(plugin, '.cursor-plugin'), { recursive: true })
  await writeFile(
    join(plugin, '.cursor-plugin/plugin.json'),
    JSON.stringify({ name: 'contains-invalid' }),
  )
  await writeSkill(
    home,
    '.cursor/plugins/local/contains-invalid/skills',
    'bad',
    'Body',
  )
  await writeFile(
    join(plugin, 'skills/bad/SKILL.md'),
    '---\nname: BAD\ndescription: test\n---\n',
  )
  const scan = await service.run('scan', { targetIds: ['cursor'] })
  const issue = scan.issues.find((item) => item.name === 'contains-invalid')
  expect(issue?.reason).toContain('name')
  expect(issue?.reason).not.toContain('skills/bad/')
  expect(issue?.warning).toContain('skills/bad/SKILL.md')
})

test('lists plugins first and folds only identical standalone resources', async () => {
  const { home, service } = await fixture()
  const plugin = '.cursor/plugins/local/sample'
  await mkdir(join(home, plugin, '.cursor-plugin'), { recursive: true })
  await writeFile(
    join(home, plugin, '.cursor-plugin/plugin.json'),
    JSON.stringify({ name: 'sample' }),
  )
  await writeSkill(home, `${plugin}/skills`, 'review', 'Bundled content')
  await writeSkill(home, '.cursor/skills', 'review', 'Bundled content')
  await writeSkill(home, '.claude/skills', 'review', 'Different content')
  await mkdir(join(home, '.claude'), { recursive: true })
  await writeFile(join(home, '.claude/CLAUDE.md'), '# Global guidance\n')
  const { candidates, warnings } = await service.run('scan', {
    targetIds: ['claude', 'cursor'],
  })
  expect(warnings).toEqual([])
  expect(
    candidates.map(({ targetId, resource }) => [
      targetId,
      resource.kind,
      resource.id,
    ]),
  ).toEqual([
    ['cursor', 'plugin', 'sample'],
    ['claude', 'instructions', 'agents'],
    ['claude', 'skill', 'review'],
    ['cursor', 'skill', 'review'],
  ])
  expect(candidates[3].bundledBy).toEqual([candidates[0].id])
  expect(candidates[2].componentConflict).toContain('sample')
})
