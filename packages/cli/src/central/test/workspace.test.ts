import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { parseGithubUrl } from '../github/github.js'
import { createRepository } from '../index.js'
import { discoverResources } from '../plugin/plugin-discover.js'
import { pluginFromFiles } from '../plugin/plugin.js'
import { compared } from '../resource.js'

const bytes = (text: string) => Buffer.from(text).toString('base64')
const skillText =
  '---\nname: review\ndescription: Review changes\n---\nLocal workflow\n'

test('migrates SQLite into neutral store/ with unified mcp.json and untouched plugin payloads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentweave-migration-'))
  try {
    const plugin = pluginFromFiles(
      {
        '.cursor-plugin/plugin.json': bytes(
          '{"name":"bundle","skills":["./custom/review"]}',
        ),
        'custom/review/SKILL.md': bytes(skillText),
        'scripts/check.sh': bytes('echo check'),
      },
      { 'scripts/check.sh': 0o755 },
      'cursor',
      true,
    )!
    const data = {
      resources: [
        plugin,
        {
          kind: 'skill',
          id: 'review',
          name: 'review',
          files: { 'SKILL.md': bytes(skillText) },
        },
        {
          kind: 'mcp',
          id: 'server',
          name: 'server',
          config: { command: 'node' },
        },
        {
          kind: 'instructions',
          id: 'rules',
          name: 'Rules',
          text: 'Initial rules',
        },
      ],
      sources: [
        {
          id: 'source',
          url: 'https://github.com/example/resources',
          revision: 'abc',
          bindings: { one: 'skill:review' },
          excluded: [],
          watchAll: true,
        },
      ],
    }
    const legacy = join(root, 'repository.sqlite')
    const db = new DatabaseSync(legacy)
    db.exec('CREATE TABLE state (id INTEGER PRIMARY KEY, data TEXT NOT NULL)')
    db.prepare('INSERT INTO state VALUES (1,?)').run(JSON.stringify(data))
    db.close()

    const before = await readFile(legacy)
    const repo = createRepository(root)
    const dir = join(root, 'store')

    expect(await repo.list()).toHaveLength(4)
    expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).toBe('Initial rules')
    expect(await readFile(join(dir, 'skills/review/SKILL.md'), 'utf8')).toBe(
      skillText,
    )
    const storedMcp = JSON.parse(await readFile(join(dir, 'mcp.json'), 'utf8'))
    expect(storedMcp.mcpServers.server).toEqual({ command: 'node' })
    // Must not generate fake .codex-plugin/plugin.json or config.toml
    await expect(
      stat(join(dir, 'plugins/bundle/.codex-plugin/plugin.json')),
    ).rejects.toThrow()
    await expect(stat(join(dir, 'config.toml'))).rejects.toThrow()
    expect(
      await readFile(join(dir, 'plugins/bundle/scripts/check.sh'), 'utf8'),
    ).toBe('echo check')

    // Direct edits on disk under neutral `store/` are picked up cleanly
    await writeFile(join(dir, 'AGENTS.md'), 'Edited rules')
    await writeFile(
      join(dir, 'mcp.json'),
      JSON.stringify(
        { mcpServers: { server: { command: 'python' } } },
        null,
        2,
      ),
    )
    await writeFile(
      join(dir, 'plugins/bundle/custom/review/SKILL.md'),
      skillText + 'Edited\n',
    )
    await rm(join(dir, 'skills/review'), { recursive: true })
    await mkdir(join(dir, 'skills/another'), { recursive: true })
    await writeFile(
      join(dir, 'skills/another/SKILL.md'),
      skillText.replace('name: review', 'name: another'),
    )

    const current = await repo.list()
    expect(current.map((r) => r.id)).toEqual([
      'rules',
      'server',
      'bundle',
      'another',
    ])
    expect(current[0].text).toBe('Edited rules')
    expect(current[1].config?.command).toBe('python')
    expect(current[2].components?.[0].files?.['SKILL.md']).toBe(
      bytes(skillText + 'Edited\n'),
    )
    await repo.remove('mcp:server')
    await expect(stat(join(dir, 'mcp.json'))).rejects.toThrow()
    expect((await repo.listSources())[0].keys).toEqual(['skill:review'])
    expect(await readFile(legacy)).toEqual(before)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('stores SSE and all neutral MCP configs directly in unified store/mcp.json', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentweave-mcp-neutral-'))
  try {
    const repo = createRepository(root)
    await repo.save({
      kind: 'mcp',
      id: 'remote',
      name: 'remote',
      config: { type: 'sse', url: 'https://example.test/sse' },
    })
    const doc = JSON.parse(await readFile(join(root, 'store/mcp.json'), 'utf8'))
    expect(doc.mcpServers.remote).toEqual({
      type: 'sse',
      url: 'https://example.test/sse',
    })
    expect((await repo.list())[0].config).toEqual({
      type: 'sse',
      url: 'https://example.test/sse',
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('automatically migrates legacy codex/ folder and config.toml into neutral store/', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentweave-legacy-codex-'))
  try {
    const legacyDir = join(root, 'codex')
    await mkdir(join(legacyDir, 'skills/hello'), { recursive: true })
    await writeFile(join(legacyDir, 'AGENTS.md'), 'Legacy rules')
    await writeFile(
      join(legacyDir, 'config.toml'),
      '[mcp_servers.docs]\nurl = "https://docs.example.test/mcp"\n',
    )
    await writeFile(
      join(legacyDir, 'skills/hello/SKILL.md'),
      '---\nname: hello\ndescription: Hello\n---\nHi\n',
    )

    const repo = createRepository(root)
    const resources = await repo.list()
    expect(resources.map((r) => `${r.kind}:${r.id}`).sort()).toEqual([
      'instructions:agents',
      'mcp:docs',
      'skill:hello',
    ])

    const mcpDoc = JSON.parse(
      await readFile(join(root, 'store/mcp.json'), 'utf8'),
    )
    expect(mcpDoc.mcpServers.docs).toEqual({
      url: 'https://docs.example.test/mcp',
    })
    expect(await readFile(join(root, 'store/AGENTS.md'), 'utf8')).toBe(
      'Legacy rules',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.each([false, true])(
  'preserves a tracked plugin when another format is discovered (legacy binding: %s)',
  async (legacy) => {
    const root = await mkdtemp(join(tmpdir(), 'agentweave-binding-'))
    try {
      const source = {
        ...parseGithubUrl('https://github.com/example/resources'),
        revision: 'initial',
        path: '',
      }
      const files: Record<string, string> = {
        'plugins/bundle/.claude-plugin/plugin.json': bytes(
          '{"name":"bundle","version":"1.0.0"}',
        ),
        'skills/review/SKILL.md': bytes(skillText),
      }
      const repository = createRepository(root, {
        github: {
          inspect: async () => ({ ...source }),
          read: async () => ({
            resources: discoverResources(files, {}, 'resources'),
            warnings: [],
          }),
        },
      })
      const preview = await repository.previewGithub(source.url)
      const pluginCandidate = preview.candidates.find(
        ({ resource }) => resource.kind === 'plugin',
      )!
      await repository.addGithub(source.url, [{ id: pluginCandidate.id }])

      if (legacy) {
        const indexPath = join(root, 'store/.agentweave-index.json')
        const catalog = JSON.parse(await readFile(indexPath, 'utf8'))
        const legacyId = createHash('sha256')
          .update(
            JSON.stringify([source.id, 'plugins/bundle', 'plugin:bundle']),
          )
          .digest('hex')
          .slice(0, 24)
        catalog.sources[0].bindings = { [legacyId]: 'plugin:bundle' }
        await writeFile(indexPath, JSON.stringify(catalog))
      }

      source.revision = 'updated'
      files['plugins/bundle/.cursor-plugin/plugin.json'] = bytes(
        '{"name":"bundle","version":"2.0.0"}',
      )
      const update = await repository.previewGithubUpdate(source.id)
      expect(update.changes).not.toContainEqual({
        key: 'plugin:bundle',
        action: 'delete',
      })
      await repository.syncGithub(source.id, undefined, update.token)
      expect(await repository.list()).toEqual([
        expect.objectContaining({ id: 'bundle', format: 'claude' }),
      ])
      expect((await repository.listSources())[0].keys).toEqual([
        'plugin:bundle',
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test('keeps .agentweave-index.json lean without embedding plugin component binary files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentweave-lean-index-'))
  try {
    const repo = createRepository(root)
    const bigBinary = Buffer.alloc(64 * 1024, 0xab).toString('base64')
    const pluginFiles = {
      'plugin.json': bytes(
        JSON.stringify({ name: 'heavy-kit', version: '1.0.0' }),
      ),
      'skills/audit/SKILL.md': bytes(
        skillText.replace('name: review', 'name: audit'),
      ),
      'skills/audit/bin/tool': bigBinary,
    }
    const [discovered] = discoverResources(
      pluginFiles,
      {},
      'heavy-kit',
      'plugin',
    )
    await repo.save(discovered)

    const indexRaw = await readFile(
      join(root, 'store/.agentweave-index.json'),
      'utf8',
    )
    expect(indexRaw.length).toBeLessThan(4096)
    expect(indexRaw).not.toContain(bigBinary.slice(0, 64))

    const loaded = await repo.list()
    expect(loaded).toHaveLength(1)
    expect(loaded[0].components?.[0]?.files?.['bin/tool']).toBe(bigBinary)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('classifies hooks-only plugin differences against repository as nonCoreOnly', () => {
  const baseFiles = {
    'plugin.json': bytes(JSON.stringify({ name: 'kit', version: '1.0.0' })),
    'skills/review/SKILL.md': bytes(skillText),
  }
  const [repoPlugin] = discoverResources(baseFiles, {}, 'kit', 'plugin')
  const [hooksVariant] = discoverResources(
    {
      ...baseFiles,
      'hooks/hooks.json': bytes('{"hooks":{"preToolUse":[]}}'),
    },
    {},
    'kit',
    'plugin',
  )
  const [coreVariant] = discoverResources(
    {
      ...baseFiles,
      'skills/review/SKILL.md': bytes(skillText + '\nUpdated rule\n'),
      'hooks/hooks.json': bytes('{"hooks":{"preToolUse":[]}}'),
    },
    {},
    'kit',
    'plugin',
  )

  const { candidates } = compared(
    [
      {
        id: 'c-hooks',
        targetId: 'codex',
        physicalPath: '/a',
        resource: hooksVariant,
      },
      {
        id: 'c-core',
        targetId: 'cursor',
        physicalPath: '/b',
        resource: coreVariant,
      },
    ],
    [repoPlugin],
  )

  expect(candidates[0].conflictWithRepository).toBe(true)
  expect(candidates[0].repositoryComparison?.pluginDifference).toEqual({
    nonCoreOnly: true,
    areas: ['hooks'],
  })

  expect(candidates[1].conflictWithRepository).toBe(true)
  expect(
    candidates[1].repositoryComparison?.pluginDifference?.nonCoreOnly,
  ).toBe(false)
  expect(candidates[1].repositoryComparison?.pluginDifference?.areas).toEqual(
    expect.arrayContaining(['Skills', 'hooks']),
  )
})
