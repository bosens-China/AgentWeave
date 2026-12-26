import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { previewSync } from '../../adapters/index.js'
import { installFixtureAgents } from '../installed-fixture.js'
import { fixture, writeSkill } from './workflow-fixture.js'

test('detects and syncs Skills through all four built-in adapters plus a JSON external adapter', async () => {
  const { home, service } = await fixture()
  await service.run('save-adapter', {
    adapter: {
      id: 'opencode',
      name: 'OpenCode',
      root: '~/.config/opencode',
      skills: '~/.config/opencode/skills',
      flatSkills: true,
      instructions: '~/.config/opencode/AGENTS.md',
      mcp: {
        path: '~/.config/opencode/opencode.json',
        key: 'mcp',
        format: 'jsonc',
        variant: 'opencode',
      },
    },
  })
  await mkdir(join(home, '.config/opencode'), { recursive: true })
  await mkdir(join(home, '.codex'), { recursive: true })

  const paths = {
    codex: '.agents/skills',
    claude: '.claude/skills',
    cursor: '.agents/skills',
    antigravity: '.gemini/config/skills',
    opencode: '.config/opencode/skills',
  }
  const skillText =
    '---\nname: common\ndescription: Shared fixture\n---\nVerify this result.\n'
  await service.run('save-resource', {
    resource: {
      kind: 'skill',
      id: 'common',
      name: 'common',
      files: { 'SKILL.md': Buffer.from(skillText).toString('base64') },
    },
  })
  await installFixtureAgents(home, 'codex', 'claude', 'cursor', 'antigravity')
  for (const [targetId, directory] of Object.entries(paths)) {
    await writeSkill(
      home,
      directory,
      `first-scan-${targetId}`,
      'Source version',
    )
    const scan = await service.run('scan', { targetIds: [targetId] })
    expect(
      scan.candidates.some(
        ({ resource }) =>
          resource.id === `first-scan-${targetId}` && resource.kind === 'skill',
      ),
      targetId,
    ).toBe(true)
    const selection = { targetId, kinds: ['skill'], keys: ['skill:common'] }
    const plan = await service.run('preview-sync', selection)
    await service.run('apply-sync', { ...selection, revision: plan.revision })
    expect(
      await readFile(join(home, directory, 'common', 'SKILL.md'), 'utf8'),
    ).toBe(skillText)
    expect(
      (await service.run('preview-sync', selection)).changes,
      targetId,
    ).toEqual([])
  }
  expect(
    (await service.run('overview')).targets.filter(({ detected }) => detected),
  ).toHaveLength(5)
})

test('translates portable MCP entries and preserves adjacent target configuration via external adapter', async () => {
  const { home, service } = await fixture()
  await service.run('save-adapter', {
    adapter: {
      id: 'opencode',
      name: 'OpenCode',
      root: '~/.config/opencode',
      mcp: {
        path: '~/.config/opencode/opencode.json',
        key: 'mcp',
        format: 'jsonc',
        variant: 'opencode',
      },
    },
  })
  const targetDir = join(home, '.config', 'opencode')
  await mkdir(targetDir, { recursive: true })
  const path = join(targetDir, 'opencode.json')
  await writeFile(
    path,
    JSON.stringify(
      {
        theme: 'light',
        mcp: {
          local: { type: 'remote', url: 'https://example.org/mcp' },
          custom: { type: 'custom', url: 'https://example.org/custom' },
        },
      },
      null,
      2,
    ),
  )
  await service.run('save-resource', {
    resource: {
      kind: 'mcp',
      id: 'docs',
      name: 'docs',
      config: { command: 'fixture-command', args: ['serve'] },
    },
  })
  const select = { targetId: 'opencode', kinds: ['mcp'], keys: ['mcp:docs'] }
  const plan = await service.run('preview-sync', select)
  expect(plan.changes.map(({ action, key }) => [action, key])).toEqual([
    ['add', 'mcp:docs'],
  ])
  await service.run('apply-sync', { ...select, revision: plan.revision })
  const adjacent = JSON.parse(await readFile(path, 'utf8'))
  expect(adjacent.theme).toBe('light')
  expect(adjacent.mcp.local.type).toBe('remote')
  expect(adjacent.mcp.docs).toMatchObject({
    type: 'local',
    command: ['fixture-command', 'serve'],
  })
  const scope = { targetId: 'opencode', kinds: ['mcp'] }
  const cleanup = await service.run('preview-sync', scope)
  expect(cleanup.warnings).toContain(
    `OpenCode 的 MCP custom（${path}）：无法转换该 MCP 传输类型`,
  )
  expect(cleanup.changes).toEqual([])
  expect(cleanup.untracked).toContainEqual(
    expect.objectContaining({ kind: 'mcp', key: 'mcp:local' }),
  )
  const prunePlan = await service.run('preview-prune', {
    targetIds: ['opencode'],
    kinds: ['mcp'],
  })
  expect(prunePlan.items.map((i) => i.key)).toEqual(['mcp:local'])
  expect(prunePlan.skipped).toContainEqual(
    expect.objectContaining({
      kind: 'mcp',
      key: 'mcp:custom',
      reason: 'unparseable',
    }),
  )
})

test('applies the same MCP validation at creation, editing and distribution', async () => {
  const { home, service } = await fixture()
  await expect(
    service.run('create-resource', {
      kind: 'mcp',
      id: 'docs',
      transport: 'streamable-http',
      url: 'relative',
    }),
  ).rejects.toThrow('HTTP(S)')
  await expect(
    service.run('create-resource', {
      kind: 'mcp',
      id: '.internal',
      transport: 'stdio',
      command: 'fixture',
    }),
  ).rejects.toThrow('标识')
  const valid = await service.run('create-resource', {
    kind: 'mcp',
    id: 'docs',
    transport: 'streamable-http',
    url: 'https://example.test/mcp',
  })
  const broken = {
    ...valid,
    id: 'broken',
    name: 'broken',
    config: { url: 'relative' },
  }
  await expect(
    service.run('save-resource', {
      revision: (await service.run('overview', { checkDrift: false }))
        .resourceRevisions['mcp:docs'],
      resource: { ...broken, id: valid.id, name: valid.name },
      replace: true,
    }),
  ).rejects.toThrow('HTTP(S)')
  expect((await service.run('overview')).resources).toEqual([valid])
  const plan = await previewSync({
    home,
    targetId: 'codex',
    kinds: ['mcp'],
    resources: [
      broken,
      { ...valid, id: '.internal', name: '.internal' },
      valid,
    ],
  })
  expect(plan.changes.map(({ key }) => key)).toEqual(['mcp:docs'])
  expect(plan.warnings).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/broken.*HTTP\(S\)/),
      expect.stringMatching(/\.internal.*标识无效/),
    ]),
  )
})

test('keeps quoted YAML keys when importing a flat Skill via external adapter', async () => {
  const { home, service } = await fixture()
  await service.run('save-adapter', {
    adapter: {
      id: 'opencode',
      name: 'OpenCode',
      root: '~/.config/opencode',
      flatSkills: true,
    },
  })
  const directory = join(home, '.config/opencode/skills')
  await mkdir(directory, { recursive: true })
  const text =
    '---\n"name": review # a valid key\ndescription: Review changes\n--- \nReview carefully.\n'
  await writeFile(join(directory, 'review.md'), text)
  const { candidates, warnings } = await service.run('scan', {
    targetIds: ['opencode'],
  })
  expect(warnings).toEqual([])
  expect(candidates.map(({ resource }) => resource)).toMatchObject([
    {
      id: 'review',
      name: 'review',
      files: { 'SKILL.md': Buffer.from(text).toString('base64') },
    },
  ])
})

test('creates local resources and converts new MCP connections for targets', async () => {
  const { home, service } = await fixture()
  const input = {
    kind: 'skill',
    id: 'code-review',
    description: 'Check code: correctness and tests.',
    text: '    Preserve Markdown indentation.\n',
  }
  await expect(
    service.run('create-resource', { ...input, id: 'Bad--Name' }),
  ).rejects.toThrow('Skill 标识')
  const skill = await service.run('create-resource', input)
  await expect(
    service.run('create-resource', { ...input, text: 'conflict' }),
  ).rejects.toThrow('重名')
  expect(
    await service.run('create-resource', {
      kind: 'instructions',
      id: 'rules',
      text: '# Local rules\n',
    }),
  ).toMatchObject({ kind: 'instructions', text: '# Local rules\n' })
  await service.run('create-resource', {
    kind: 'mcp',
    id: 'command',
    transport: 'stdio',
    command: 'node',
    args: ['server.js'],
  })
  await service.run('create-resource', {
    kind: 'mcp',
    id: 'remote',
    transport: 'streamable-http',
    url: 'https://example.org/mcp',
  })
  await service.run('create-resource', {
    kind: 'mcp',
    id: 'legacy',
    transport: 'sse',
    url: 'https://example.org/sse',
  })
  const { sources, targets, mcpProtocolBaseline } =
    await service.run('overview')
  expect(sources).toEqual([])
  expect(mcpProtocolBaseline).toBe('2026-07-28')
  expect(targets.find(({ id }) => id === 'codex')?.mcpTransports).toEqual([
    'stdio',
    'streamable-http',
  ])
  const skillPath = join(home, '.claude/skills/code-review/SKILL.md')
  await expect(readFile(skillPath)).rejects.toMatchObject({ code: 'ENOENT' })
  const skillScope = { targetId: 'claude', kinds: ['skill'] }
  const skillPlan = await service.run('preview-sync', skillScope)
  await service.run('apply-sync', {
    ...skillScope,
    revision: skillPlan.revision,
  })
  const installed = await readFile(skillPath, 'utf8')
  expect(installed).toEqual(
    Buffer.from(skill.files!['SKILL.md'], 'base64').toString(),
  )
  expect(installed).toContain(
    'description: "Check code: correctness and tests."\n---\n\n    Preserve',
  )
  const claudeMcpScope = { targetId: 'claude', kinds: ['mcp'] }
  const claudeMcp = await service.run('preview-sync', claudeMcpScope)
  expect(claudeMcp.warnings).toEqual([])
  await service.run('apply-sync', {
    ...claudeMcpScope,
    revision: claudeMcp.revision,
  })
  expect(
    JSON.parse(await readFile(join(home, '.claude.json'), 'utf8')).mcpServers,
  ).toMatchObject({
    command: { command: 'node', args: ['server.js'] },
    legacy: { type: 'sse', url: 'https://example.org/sse' },
    remote: { type: 'http', url: 'https://example.org/mcp' },
  })
  expect((await service.run('preview-sync', claudeMcpScope)).changes).toEqual(
    [],
  )
  const codex = await service.run('preview-sync', {
    targetId: 'codex',
    kinds: ['mcp'],
  })
  expect(codex.warnings).toContain('legacy → Codex：该目标无法转换 SSE 配置')
  expect(codex.changes.map(({ key }) => key)).toEqual([
    'mcp:command',
    'mcp:remote',
  ])
})

test('imports AGENTS.md and installs fenced block under native target name', async () => {
  const { home, service } = await fixture()
  await mkdir(join(home, '.codex'))
  const instructions = '# Team rules\n\nKeep changes focused.\n'
  await writeFile(join(home, '.codex', 'AGENTS.md'), instructions)
  const { candidates } = await service.run('scan', { targetIds: ['codex'] })
  const selected = candidates.find(
    ({ resource }) => resource.kind === 'instructions',
  )
  await service.run('import', {
    selections: [{ id: selected!.id }],
    targetIds: ['codex'],
  })
  const scope = { targetId: 'claude', kinds: ['instructions'] }
  const plan = await service.run('preview-sync', scope)
  expect(plan.changes.map(({ action, key }) => [action, key])).toEqual([
    ['add', 'instructions:agents'],
  ])
  await service.run('apply-sync', { ...scope, revision: plan.revision })
  expect(await readFile(join(home, '.claude', 'CLAUDE.md'), 'utf8')).toBe(
    '<!-- agentweave:start -->\n# Team rules\n\nKeep changes focused.\n<!-- agentweave:end -->\n',
  )
})

test('syncs the active Codex instructions via fenced block and removes only the managed block on clear', async () => {
  const { home, service } = await fixture()
  await mkdir(join(home, '.codex'))
  const fallback = join(home, '.codex/AGENTS.md')
  const override = join(home, '.codex/AGENTS.override.md')
  await writeFile(fallback, 'Fallback rules\n')
  await writeFile(override, '')
  const scan = () => service.run('scan', { targetIds: ['codex'] })
  expect((await scan()).candidates[0].resource.text).toBe('Fallback rules\n')
  await writeFile(override, 'Override rules\n')
  expect((await scan()).candidates[0].resource.text).toBe('Override rules\n')
  await service.run('create-resource', {
    kind: 'instructions',
    id: 'team',
    text: 'Central rules\n',
  })
  const scope = { targetId: 'codex', kinds: ['instructions'] }
  const plan = await service.run('preview-sync', scope)
  expect(plan.changes.map(({ action, path }) => [action, path])).toEqual([
    ['overwrite', override],
  ])
  await service.run('apply-sync', { ...scope, revision: plan.revision })
  expect(await readFile(override, 'utf8')).toBe(
    'Override rules\n<!-- agentweave:start -->\nCentral rules\n<!-- agentweave:end -->\n',
  )
  expect(await readFile(fallback, 'utf8')).toBe('Fallback rules\n')
  const overview = await service.run('overview', { checkDrift: false })
  const rule = overview.resources.find(({ kind }) => kind === 'instructions')!
  await service.run('save-resource', {
    resource: { ...rule, text: '' },
    replace: true,
    revision: overview.resourceRevisions['instructions:team'],
  })
  const cleanupScope = {
    ...scope,
    mode: 'selected',
    keys: ['instructions:team'],
  }
  const cleanup = await service.run('preview-sync', cleanupScope)
  expect(
    cleanup.changes.map(({ action, path, key }) => [action, path, key]),
  ).toEqual([['overwrite', override, 'instructions:team']])
  await service.run('apply-sync', {
    ...cleanupScope,
    revision: cleanup.revision,
  })
  expect(await readFile(override, 'utf8')).toBe('Override rules\n')
  expect(await readFile(fallback, 'utf8')).toBe('Fallback rules\n')
})
