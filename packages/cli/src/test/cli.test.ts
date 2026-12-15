import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { installFixtureAgents } from './installed-fixture.js'

// Each CLI test starts several separate processes, which is slower on CI.
vi.setConfig({ testTimeout: 20_000 })

const cliEntry = resolve(fileURLToPath(new URL('../cli.ts', import.meta.url)))
const tsxBin = resolve(
  fileURLToPath(new URL('../../../../node_modules/.bin/tsx', import.meta.url)),
)

const fixtureDirectories: string[] = []

async function createCliFixture() {
  const home = await mkdtemp(join(tmpdir(), 'agentweave-cli-'))
  fixtureDirectories.push(home)
  await installFixtureAgents(home, 'cursor', 'codex')
  const root = join(home, 'AgentWeave')

  function runCli(args: string[]) {
    return execFileSync(tsxBin, [cliEntry, '--root', root, ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf8',
    })
  }

  return { home, root, runCli }
}

afterEach(async () => {
  await Promise.all(
    fixtureDirectories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

describe('cli coverage commands', () => {
  test('supports init --skip and profile listing/updating', async () => {
    const { runCli } = await createCliFixture()
    expect(runCli(['init', '--skip'])).toContain('已跳过首次导入')

    const status = JSON.parse(runCli(['status', '--json']))
    expect(status.initialized).toBe(true)

    expect(runCli(['profile'])).toContain('当前未设置启动检查范围')
    expect(runCli(['profile', 'cursor', 'skill', 'mcp'])).toContain(
      '已保存启动检查设置',
    )
    const profiles = JSON.parse(runCli(['profile', '--json']))
    expect(profiles).toEqual([{ targetId: 'cursor', kinds: ['skill', 'mcp'] }])
    expect(runCli(['profile'])).toContain('cursor  skill、mcp')

    runCli(['profile', 'cursor'])
    expect(JSON.parse(runCli(['profile', '--json']))).toEqual([])
  })

  test('supports create with --tag, --env, --header and show/save roundtrip', async () => {
    const { home, runCli } = await createCliFixture()
    const bodyFile = join(home, 'review.md')
    await writeFile(bodyFile, '# Review\nCheck edge cases.\n')

    runCli([
      'create',
      'skill',
      'code-review',
      '--description',
      'Review code changes',
      '--file',
      bodyFile,
      '--tag',
      'team',
      '--tag',
      'qa',
    ])
    runCli([
      'create',
      'mcp',
      'local-tool',
      '--command',
      'node',
      '--arg',
      'server.js',
      '--env',
      'API_KEY=secret=1',
      '--tag',
      'local',
    ])
    runCli([
      'create',
      'mcp',
      'remote-docs',
      '--url',
      'https://example.com/mcp',
      '--header',
      'Authorization=Bearer token',
      '--tag',
      'remote',
    ])

    const skill = JSON.parse(runCli(['show', 'skill:code-review', '--json']))
    expect(skill.tags).toEqual(['qa', 'team'])
    expect(
      runCli(['show', 'skill:code-review', '--file', 'SKILL.md']),
    ).toContain('Check edge cases.')

    const localMcp = JSON.parse(runCli(['show', 'mcp:local-tool', '--json']))
    expect(localMcp.tags).toEqual(['local'])
    expect(localMcp.config.env).toEqual({ API_KEY: 'secret=1' })

    const remoteMcp = JSON.parse(runCli(['show', 'mcp:remote-docs', '--json']))
    expect(remoteMcp.tags).toEqual(['remote'])
    expect(remoteMcp.config.headers).toEqual({
      Authorization: 'Bearer token',
    })

    // Roundtrip: show --json -> modify -> save --overwrite --yes
    const exportedFile = join(home, 'exported.json')
    remoteMcp.tags = ['remote', 'edited']
    await writeFile(exportedFile, JSON.stringify(remoteMcp, null, 2))
    runCli(['save', exportedFile, '--overwrite', '--yes'])
    const updated = JSON.parse(runCli(['show', 'mcp:remote-docs', '--json']))
    expect(updated.tags).toEqual(['edited', 'remote'])
    expect(() =>
      runCli(['save', exportedFile, '--overwrite', '--yes']),
    ).toThrow('其他操作更新')
    expect(() =>
      runCli([
        'save',
        exportedFile,
        '--overwrite',
        '--yes',
        '--revision',
        'outdated',
      ]),
    ).toThrow('其他操作更新')
  })

  test('supports scan issues/missing output and source files/read/save', async () => {
    const { home, runCli } = await createCliFixture()
    const skillDir = join(home, '.cursor/skills/sample')
    await mkdir(skillDir, { recursive: true })
    const skillPath = join(skillDir, 'SKILL.md')
    await writeFile(
      skillPath,
      '---\nname: sample\ndescription: Initial\n---\nOriginal body\n',
    )

    const pluginDir = join(home, '.cursor/plugins/local/demo-kit')
    await mkdir(join(pluginDir, '.cursor-plugin'), { recursive: true })
    await writeFile(
      join(pluginDir, '.cursor-plugin/plugin.json'),
      JSON.stringify({ name: 'demo-kit' }),
    )
    await mkdir(join(pluginDir, 'skills/sub'), { recursive: true })
    await writeFile(
      join(pluginDir, 'skills/sub/SKILL.md'),
      '---\nname: sub\ndescription: Sub skill\n---\nSub body\n',
    )

    const scan = JSON.parse(runCli(['scan', 'cursor', '--json']))
    const skillCandidate = scan.candidates.find(
      (c: { resource: { kind: string; id: string } }) =>
        c.resource.kind === 'skill' && c.resource.id === 'sample',
    )
    const pluginCandidate = scan.candidates.find(
      (c: { resource: { kind: string; id: string } }) =>
        c.resource.kind === 'plugin' && c.resource.id === 'demo-kit',
    )
    expect(skillCandidate).toBeDefined()
    expect(pluginCandidate).toBeDefined()

    // source files for plugin
    const pluginFiles = JSON.parse(
      runCli(['source', 'files', pluginCandidate.id, '--json']),
    )
    expect(pluginFiles.files).toContain('.cursor-plugin/plugin.json')
    expect(pluginFiles.files).toContain('skills/sub/SKILL.md')

    // source read & save for skill
    const readResult = JSON.parse(
      runCli(['source', 'read', skillCandidate.id, '--json']),
    )
    expect(readResult.content).toContain('Original body')

    const editedFile = join(home, 'edited-skill.md')
    await writeFile(
      editedFile,
      readResult.content.replace('Original body', 'Updated body'),
    )
    const saveResult = JSON.parse(
      runCli([
        'source',
        'save',
        skillCandidate.id,
        '--file',
        editedFile,
        '--revision',
        readResult.revision,
        '--yes',
        '--json',
      ]),
    )
    expect(saveResult.updatedId).toBeDefined()
    expect(await readFile(skillPath, 'utf8')).toContain('Updated body')

    // Import then remove local file to verify missing appears in scan text output
    runCli(['import', saveResult.updatedId])
    await rm(skillDir, { recursive: true, force: true })
    const scanText = runCli(['scan', 'cursor'])
    expect(scanText).toContain('已移除')
    expect(scanText).toContain('skill:sample')
  })

  test('supports github list when empty', async () => {
    const { runCli } = await createCliFixture()
    expect(runCli(['github', 'list'])).toContain('还没有添加 GitHub 来源')
    expect(JSON.parse(runCli(['github', 'list', '--json']))).toEqual([])
  })

  test('status shows cross-platform sync status and sync --all distributes to multiple targets', async () => {
    const { home, runCli } = await createCliFixture()
    await installFixtureAgents(home, 'claude')
    const skillDir = join(home, '.claude/skills/shared-skill')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: shared-skill\ndescription: Shared skill\n---\n\nHello\n',
    )

    runCli(['init', '--yes'])

    const statusJson = JSON.parse(runCli(['status', '--json']))
    const byTarget = new Map(
      statusJson.syncStatus.map(
        (item: { targetId: string; statuses: Record<string, string> }) => [
          item.targetId,
          item.statuses,
        ],
      ),
    )
    expect(
      (byTarget.get('claude') as Record<string, string>)['skill:shared-skill'],
    ).toBe('synced')
    expect(
      (byTarget.get('codex') as Record<string, string>)['skill:shared-skill'],
    ).toBe('missing')

    const statusText = runCli(['status'])
    expect(statusText).toContain('平台同步状态')
    expect(statusText).toContain('skill:shared-skill')

    const inferredPreview = JSON.parse(
      runCli(['sync', 'codex', '--resource', 'skill:shared-skill', '--json']),
    )
    expect(inferredPreview.changes.length).toBeGreaterThan(0)

    const applied = JSON.parse(
      runCli([
        'sync',
        '--all',
        '--target',
        'codex',
        '--target',
        'cursor',
        '--apply',
        '--yes',
        '--json',
      ]),
    )
    expect(
      applied.map((item: { targetId: string }) => item.targetId).sort(),
    ).toEqual(['codex', 'cursor'])

    const afterJson = JSON.parse(runCli(['status', '--json']))
    const afterByTarget = new Map(
      afterJson.syncStatus.map(
        (item: { targetId: string; statuses: Record<string, string> }) => [
          item.targetId,
          item.statuses,
        ],
      ),
    )
    expect(
      (afterByTarget.get('codex') as Record<string, string>)[
        'skill:shared-skill'
      ],
    ).toBe('synced')
    expect(
      (afterByTarget.get('cursor') as Record<string, string>)[
        'skill:shared-skill'
      ],
    ).toBe('synced')
  })

  test('sync --all filters keys by explicit kind, rejects unknown kinds, and deduplicates targets', async () => {
    const { home, runCli } = await createCliFixture()
    await installFixtureAgents(home, 'claude')
    const skillDir = join(home, '.claude/skills/only-skill')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: only-skill\ndescription: Skill\n---\n\nBody\n',
    )
    await writeFile(
      join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: { echo: { command: 'npx', args: ['-y', 'echo'] } },
      }),
    )

    runCli(['init', '--yes'])

    const skillOnly = JSON.parse(
      runCli([
        'sync',
        '--all',
        'skill',
        '--target',
        'codex',
        '--target',
        'codex',
        '--json',
      ]),
    )
    expect(skillOnly).toHaveLength(1)
    expect(skillOnly[0].targetId).toBe('codex')
    expect(
      skillOnly[0].changes.every((c: { kind: string }) => c.kind === 'skill'),
    ).toBe(true)

    expect(() => runCli(['sync', '--all', 'skll'])).toThrow('未知的资源类型')
  })

  test('supports rules show/set/import/sync and list kind filtering', async () => {
    const { home, runCli } = await createCliFixture()

    const initial = JSON.parse(runCli(['rules', 'show', '--json']))
    expect(initial.exists).toBe(false)
    expect(initial.text).toBe('')

    runCli(['rules', 'set', '--text', '默认用 ELI5 的方式说话', '--json'])
    const saved = JSON.parse(runCli(['rules', 'show', '--json']))
    expect(saved.exists).toBe(true)
    expect(saved.text).toContain('默认用 ELI5 的方式说话')

    const syncResults = JSON.parse(
      runCli([
        'rules',
        'sync',
        '--target',
        'codex',
        '--target',
        'cursor',
        '--apply',
        '--yes',
        '--json',
      ]),
    )
    expect(
      syncResults.map((item: { targetId: string }) => item.targetId).sort(),
    ).toEqual(['codex', 'cursor'])

    expect(await readFile(join(home, '.codex/AGENTS.md'), 'utf8')).toContain(
      '默认用 ELI5 的方式说话',
    )
    const cursorMdc = await readFile(
      join(home, '.cursor/rules/agentweave.mdc'),
      'utf8',
    )
    expect(cursorMdc).toContain('alwaysApply: true')
    expect(cursorMdc).toContain('默认用 ELI5 的方式说话')

    // Import from codex after editing it, and save back to central store
    await writeFile(
      join(home, '.codex/AGENTS.md'),
      '<!-- agentweave:start -->\n从 Codex 导入的新规则\n<!-- agentweave:end -->\n',
    )
    const imported = JSON.parse(
      runCli(['rules', 'import', 'codex', '--save', '--json']),
    )
    expect(imported.saved).toBe(true)
    expect(imported.content).toContain('从 Codex 导入的新规则')
    expect(JSON.parse(runCli(['rules', 'show', '--json'])).text).toContain(
      '从 Codex 导入的新规则',
    )

    // list kind filter
    expect(JSON.parse(runCli(['list', 'instructions', '--json']))).toHaveLength(
      1,
    )
    expect(JSON.parse(runCli(['list', 'skill', '--json']))).toHaveLength(0)
    expect(() => runCli(['list', 'unknown'])).toThrow('未知的资源类型')
  })

  test('supports scan --kind + 8-char short ID import, managed-block preview label, deduplicated identical skills, and selective deletion after remove', async () => {
    const { home, root, runCli } = await createCliFixture()
    await installFixtureAgents(home, 'codex', 'cursor')

    // Put identical skill content in two paths read by cursor to verify dedup
    const skillBody =
      '---\nname: dup-skill\ndescription: Identical skill\n---\n\nSame body.\n'
    await mkdir(join(home, '.agents/skills/dup-skill'), { recursive: true })
    await mkdir(join(home, '.codex/skills/dup-skill'), { recursive: true })
    await writeFile(join(home, '.agents/skills/dup-skill/SKILL.md'), skillBody)
    await writeFile(join(home, '.codex/skills/dup-skill/SKILL.md'), skillBody)

    // Pre-existing AGENTS.md to verify rules sync preview says 更新受管块
    await writeFile(join(home, '.codex/AGENTS.md'), '# Existing Rules\n')
    runCli(['rules', 'set', '--text', 'Keep replies concise.'])
    const rulesPreview = runCli(['rules', 'sync', '--target', 'codex'])
    expect(rulesPreview).toContain('更新受管块（保留原内容）')

    const scanJson = JSON.parse(runCli(['scan', '--kind', 'skill', '--json']))
    const dupCandidates = scanJson.candidates.filter(
      (c: { resource: { id: string } }) => c.resource.id === 'dup-skill',
    )
    expect(dupCandidates.length).toBeGreaterThanOrEqual(1)

    const scanText = runCli(['scan', '--kind', 'skill'])
    const shortId = dupCandidates[0].id.slice(0, 8)
    expect(scanText).toContain(shortId)
    expect(scanText).toContain('skill')
    expect(scanText).toContain('dup-skill')
    if (dupCandidates.length > 1) {
      expect(scanText).toContain('重复副本（内容相同）')
    }

    // Import using the 8-char prefix
    runCli(['import', shortId])
    expect(JSON.parse(runCli(['list', 'skill', '--json']))).toHaveLength(1)
    const settings = JSON.parse(
      await readFile(join(root, 'agentweave-settings.json'), 'utf8'),
    )
    expect(settings.bindings).toContainEqual(
      expect.objectContaining({ key: 'skill:dup-skill' }),
    )
    expect(Object.keys(settings.baselines)).toEqual(
      expect.arrayContaining([expect.stringContaining('dup-skill')]),
    )

    // Create an MCP, sync it to codex, then remove from central and selectively delete it
    runCli([
      'create',
      'mcp',
      'temp-mcp',
      '--url',
      'https://temp.example.test/mcp',
      '--transport',
      'streamable-http',
    ])
    runCli(['sync', 'codex', '--resource', 'mcp:temp-mcp', '--apply', '--yes'])
    expect(await readFile(join(home, '.codex/config.toml'), 'utf8')).toContain(
      'temp-mcp',
    )

    runCli(['remove', 'mcp:temp-mcp', '--yes'])
    runCli(['sync', '--all', '--resource', 'mcp:temp-mcp', '--apply', '--yes'])
    expect(
      await readFile(join(home, '.codex/config.toml'), 'utf8'),
    ).not.toContain('temp-mcp')
  })

  test('allows direct CLI import for nonCoreOnly plugin conflicts while blocking core conflicts without --replace', async () => {
    const { home, runCli } = await createCliFixture()

    const pluginDir = join(home, '.cursor/plugins/local/diff-kit')
    await mkdir(join(pluginDir, '.cursor-plugin'), { recursive: true })
    await mkdir(join(pluginDir, 'skills/review'), { recursive: true })
    await writeFile(
      join(pluginDir, '.cursor-plugin/plugin.json'),
      JSON.stringify({ name: 'diff-kit', version: '1.0.0' }),
    )
    await writeFile(
      join(pluginDir, 'skills/review/SKILL.md'),
      '---\nname: review\ndescription: Review\n---\n\nOriginal body\n',
    )

    // Initial import into central repository
    const initialScan = JSON.parse(runCli(['scan', 'cursor', '--json']))
    const initialPlugin = initialScan.candidates.find(
      (c: { resource: { kind: string; id: string } }) =>
        c.resource.kind === 'plugin' && c.resource.id === 'diff-kit',
    )
    expect(initialPlugin).toBeDefined()
    runCli(['import', initialPlugin.id])

    // Add a hooks-only (non-core) file locally
    await mkdir(join(pluginDir, 'hooks'), { recursive: true })
    await writeFile(join(pluginDir, 'hooks/hooks.json'), '{"hooks":[]}\n')

    const nonCoreScanText = runCli(['scan', 'cursor'])
    expect(nonCoreScanText).toContain('核心一致，允许直接导入')
    const nonCoreScan = JSON.parse(runCli(['scan', 'cursor', '--json']))
    const nonCoreCandidate = nonCoreScan.candidates.find(
      (c: { resource: { kind: string; id: string } }) =>
        c.resource.kind === 'plugin' && c.resource.id === 'diff-kit',
    )
    expect(
      nonCoreCandidate.repositoryComparison?.pluginDifference?.nonCoreOnly,
    ).toBe(true)

    // Direct import without --replace succeeds for nonCoreOnly differences
    runCli(['import', nonCoreCandidate.id.slice(0, 8)])
    const updatedPlugin = JSON.parse(
      runCli(['show', 'plugin:diff-kit', '--json']),
    )
    expect(Object.keys(updatedPlugin.files)).toContain(
      '.cursor/hooks/hooks.json',
    )

    // Now make a core difference (modify SKILL.md): direct import without --replace must fail
    await writeFile(
      join(pluginDir, 'skills/review/SKILL.md'),
      '---\nname: review\ndescription: Review\n---\n\nChanged core body\n',
    )
    const coreScan = JSON.parse(runCli(['scan', 'cursor', '--json']))
    const coreCandidate = coreScan.candidates.find(
      (c: { resource: { kind: string; id: string } }) =>
        c.resource.kind === 'plugin' && c.resource.id === 'diff-kit',
    )
    expect(
      coreCandidate.repositoryComparison?.pluginDifference?.nonCoreOnly,
    ).toBe(false)
    expect(() => runCli(['import', coreCandidate.id.slice(0, 8)])).toThrow(
      '重名',
    )
  })
})
