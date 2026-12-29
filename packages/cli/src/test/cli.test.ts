import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'
import { runCli as executeCli } from '../cli-runner.js'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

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

  async function runCli(args: string[]) {
    const output: string[] = []
    await executeCli({
      args: ['--root', root, ...args],
      home,
      isTTY: false,
      write: (line) => output.push(line),
    })
    return output.join('\n')
  }

  function runCliProcess(args: string[]) {
    return execFileSync(tsxBin, [cliEntry, '--root', root, ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf8',
    })
  }

  return { home, root, runCli, runCliProcess }
}

afterEach(async () => {
  await Promise.all(
    fixtureDirectories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

describe('cli coverage commands', () => {
  test('executes the standalone CLI entrypoint and reports unknown commands with non-zero exit', async () => {
    const { runCliProcess } = await createCliFixture()
    expect(runCliProcess(['init', '--skip'])).toContain('已跳过首次导入')
    expect(() => runCliProcess(['unknown-command'])).toThrow('未知命令')

    let stdout = ''
    let status: number | null = null
    try {
      runCliProcess(['scan', '--json'])
    } catch (err) {
      const e = err as { status?: number; stdout?: string }
      status = e.status ?? null
      stdout = e.stdout ?? ''
    }
    expect(status).toBe(1)
    expect(JSON.parse(stdout)).toMatchObject({
      ok: false,
      error: {
        code: 'CLI_ERROR',
        message: expect.stringContaining('未知命令'),
        hint: expect.stringContaining('agentweave inspect'),
      },
    })
  })

  test('supports init --skip, capabilities --json, --help, and rejects removed commands', async () => {
    const { runCli } = await createCliFixture()
    expect(await runCli(['init', '--skip'])).toContain('已跳过首次导入')

    const status = JSON.parse(await runCli(['status', '--json']))
    expect(status.initialized).toBe(true)

    const caps = JSON.parse(await runCli(['capabilities', '--json']))
    expect(caps).toMatchObject({ apiVersions: [1], features: [] })

    const helpText = await runCli(['--help'])
    for (const removed of [
      'agentweave scan',
      'agentweave source',
      'agentweave create',
      'agentweave save',
      'agentweave profile',
      'agentweave distribute',
    ]) {
      expect(helpText).not.toContain(removed)
    }
    const removedChecks: Array<[string[], string]> = [
      [['scan'], 'agentweave inspect'],
      [['source', 'files', 'abc'], 'physicalPath'],
      [['create', 'skill', 'demo'], '~/AgentWeave/store/'],
      [['save', 'demo.json'], '~/AgentWeave/store/'],
      [['profile'], 'agentweave policy'],
      [['distribute', '--from', '.', '--target', 'cursor'], 'agentweave build'],
    ]
    for (const [removedCmd, expectedHint] of removedChecks) {
      let caught: (Error & { hint?: string }) | undefined
      try {
        await runCli(removedCmd)
      } catch (err) {
        caught = err as Error & { hint?: string }
      }
      expect(caught?.message).toContain('未知命令')
      expect(caught?.hint).toContain(expectedHint)
    }
  })

  test('supports show (--json and --file) and remove for central store resources', async () => {
    const { home, root, runCli } = await createCliFixture()
    const service = createService({ home, root })

    await service.run('create-resource', {
      kind: 'skill',
      id: 'code-review',
      description: 'Review code changes',
      text: '# Review\nCheck edge cases.\n',
      tags: ['team', 'qa'],
    })
    await service.run('create-resource', {
      kind: 'mcp',
      id: 'remote-docs',
      transport: 'streamable-http',
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer token' },
      tags: ['remote'],
    })

    const skill = JSON.parse(
      await runCli(['show', 'skill:code-review', '--json']),
    )
    expect(skill.tags).toEqual(['qa', 'team'])
    expect(
      await runCli(['show', 'skill:code-review', '--file', 'SKILL.md']),
    ).toContain('Check edge cases.')

    const remoteMcp = JSON.parse(
      await runCli(['show', 'mcp:remote-docs', '--json']),
    )
    expect(remoteMcp.tags).toEqual(['remote'])
    expect(remoteMcp.config.headers).toEqual({
      Authorization: 'Bearer token',
    })

    const removed = JSON.parse(
      await runCli(['remove', 'mcp:remote-docs', '--yes', '--json']),
    )
    expect(removed).toEqual({ removed: true, key: 'mcp:remote-docs' })
    expect(JSON.parse(await runCli(['list', 'mcp', '--json']))).toEqual([])
  })

  test('supports github list when empty', async () => {
    const { runCli } = await createCliFixture()
    expect(await runCli(['github', 'list'])).toContain('还没有添加 GitHub 来源')
    expect(JSON.parse(await runCli(['github', 'list', '--json']))).toEqual([])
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

    await runCli(['init', '--yes'])

    const statusJson = JSON.parse(await runCli(['status', '--json']))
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

    const statusText = await runCli(['status'])
    expect(statusText).toContain('平台同步状态')
    expect(statusText).toContain('skill:shared-skill')

    const inferredPreview = JSON.parse(
      await runCli([
        'sync',
        'codex',
        '--resource',
        'skill:shared-skill',
        '--json',
      ]),
    )
    expect(inferredPreview.changes.length).toBeGreaterThan(0)

    const applied = JSON.parse(
      await runCli([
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

    const afterJson = JSON.parse(await runCli(['status', '--json']))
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

    await runCli(['init', '--yes'])

    const skillOnly = JSON.parse(
      await runCli([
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

    await expect(runCli(['sync', '--all', 'skll'])).rejects.toThrow(
      '未知的资源类型',
    )
  })

  test('supports rules show/set/import/sync and list kind filtering', async () => {
    const { home, runCli } = await createCliFixture()

    const initial = JSON.parse(await runCli(['rules', 'show', '--json']))
    expect(initial.exists).toBe(false)
    expect(initial.text).toBe('')

    await runCli(['rules', 'set', '--text', '默认用 ELI5 的方式说话', '--json'])
    const saved = JSON.parse(await runCli(['rules', 'show', '--json']))
    expect(saved.exists).toBe(true)
    expect(saved.text).toContain('默认用 ELI5 的方式说话')

    const syncResults = JSON.parse(
      await runCli([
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
      await runCli(['rules', 'import', 'codex', '--save', '--json']),
    )
    expect(imported.saved).toBe(true)
    expect(imported.content).toContain('从 Codex 导入的新规则')
    expect(
      JSON.parse(await runCli(['rules', 'show', '--json'])).text,
    ).toContain('从 Codex 导入的新规则')

    // list kind filter
    expect(
      JSON.parse(await runCli(['list', 'instructions', '--json'])),
    ).toHaveLength(1)
    expect(JSON.parse(await runCli(['list', 'skill', '--json']))).toHaveLength(
      0,
    )
    await expect(runCli(['list', 'unknown'])).rejects.toThrow('未知的资源类型')
  })

  test('supports inspect --kind + 8-char short ID import, managed-block preview label, and selective deletion after remove', async () => {
    const { home, root, runCli } = await createCliFixture()
    const service = createService({ home, root })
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
    await runCli(['rules', 'set', '--text', 'Keep replies concise.'])
    const rulesPreview = await runCli(['rules', 'sync', '--target', 'codex'])
    expect(rulesPreview).toContain('更新受管块（保留原内容）')

    const inspectJson = JSON.parse(
      await runCli(['inspect', '--kind', 'skill', '--json']),
    )
    const dupCandidates = inspectJson.items.filter(
      (c: { resourceId: string }) => c.resourceId === 'dup-skill',
    )
    expect(dupCandidates.length).toBeGreaterThanOrEqual(1)

    const inspectText = await runCli(['inspect', '--kind', 'skill'])
    const shortId = dupCandidates[0].id.slice(0, 8)
    expect(inspectText).toContain(shortId)
    expect(inspectText).toContain('skill')
    expect(inspectText).toContain('dup-skill')

    // Import using the 8-char prefix
    await runCli(['import', shortId])
    expect(JSON.parse(await runCli(['list', 'skill', '--json']))).toHaveLength(
      1,
    )
    const settings = JSON.parse(
      await readFile(join(root, 'agentweave-settings.json'), 'utf8'),
    )
    expect(settings.bindings).toContainEqual(
      expect.objectContaining({ key: 'skill:dup-skill' }),
    )
    expect(Object.keys(settings.baselines)).toEqual(
      expect.arrayContaining([expect.stringContaining('dup-skill')]),
    )

    // Create an MCP in central store, sync it to codex, then remove from central and selectively delete it
    await service.run('create-resource', {
      kind: 'mcp',
      id: 'temp-mcp',
      url: 'https://temp.example.test/mcp',
      transport: 'streamable-http',
    })
    await runCli([
      'sync',
      'codex',
      '--resource',
      'mcp:temp-mcp',
      '--apply',
      '--yes',
    ])
    expect(await readFile(join(home, '.codex/config.toml'), 'utf8')).toContain(
      'temp-mcp',
    )

    await runCli(['remove', 'mcp:temp-mcp', '--yes'])
    await runCli([
      'sync',
      '--all',
      '--resource',
      'mcp:temp-mcp',
      '--apply',
      '--yes',
    ])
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
    const initialInspect = JSON.parse(
      await runCli(['inspect', 'cursor', '--json']),
    )
    const initialPlugin = initialInspect.items.find(
      (c: { kind: string; resourceId: string }) =>
        c.kind === 'plugin' && c.resourceId === 'diff-kit',
    )
    expect(initialPlugin).toBeDefined()
    await runCli(['import', initialPlugin.id])

    // Add a hooks-only (non-core) file locally
    await mkdir(join(pluginDir, 'hooks'), { recursive: true })
    await writeFile(join(pluginDir, 'hooks/hooks.json'), '{"hooks":[]}\n')

    const nonCoreInspect = JSON.parse(
      await runCli(['inspect', 'cursor', '--json']),
    )
    const nonCoreCandidate = nonCoreInspect.items.find(
      (c: { kind: string; resourceId: string }) =>
        c.kind === 'plugin' && c.resourceId === 'diff-kit',
    )
    expect(
      nonCoreCandidate.repositoryComparison?.pluginDifference?.nonCoreOnly,
    ).toBe(true)

    // Direct import without --replace succeeds for nonCoreOnly differences
    await runCli(['import', nonCoreCandidate.id.slice(0, 8)])
    const updatedPlugin = JSON.parse(
      await runCli(['show', 'plugin:diff-kit', '--json']),
    )
    expect(Object.keys(updatedPlugin.files)).toContain(
      '.cursor/hooks/hooks.json',
    )

    // Now make a core difference (modify SKILL.md): direct import without --replace must fail
    await writeFile(
      join(pluginDir, 'skills/review/SKILL.md'),
      '---\nname: review\ndescription: Review\n---\n\nChanged core body\n',
    )
    const coreInspect = JSON.parse(
      await runCli(['inspect', 'cursor', '--json']),
    )
    const coreCandidate = coreInspect.items.find(
      (c: { kind: string; resourceId: string }) =>
        c.kind === 'plugin' && c.resourceId === 'diff-kit',
    )
    expect(
      coreCandidate.repositoryComparison?.pluginDifference?.nonCoreOnly,
    ).toBe(false)
    await expect(
      runCli(['import', coreCandidate.id.slice(0, 8)]),
    ).rejects.toThrow('重名')
  })
})
