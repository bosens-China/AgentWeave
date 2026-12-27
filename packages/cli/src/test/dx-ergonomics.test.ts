import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveCandidateById } from '../central/candidate-resolve.js'
import { buildGithubSourceId } from '../central/github/github-url.js'
import { runCli } from '../cli-runner.js'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []
const cliEntry = resolve(fileURLToPath(new URL('../cli.ts', import.meta.url)))
const tsxBin = resolve(
  fileURLToPath(new URL('../../../../node_modules/.bin/tsx', import.meta.url)),
)

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

async function createSandboxHome(targets: string[]) {
  const home = await mkdtemp(join(tmpdir(), 'agentweave-dx-'))
  tempDirs.push(home)
  const binaries = targets.map((t) => (t === 'antigravity' ? 'agy' : t))
  await installFixtureAgents(home, ...binaries)
  return home
}

async function cliJson<T = unknown>(
  home: string,
  root: string,
  args: string[],
): Promise<T> {
  const lines: string[] = []
  await runCli({
    home,
    args: ['--root', root, ...args, '--json'],
    write: (line) => lines.push(line),
    isTTY: false,
  })
  return JSON.parse(lines.join('\n')) as T
}

describe('CLI DX ergonomics & AI-First contracts', () => {
  it('supports dash-prefixed --arg values and returns structured JSON on remove', async () => {
    const home = await createSandboxHome(['cursor'])
    const root = join(home, 'AgentWeave')

    const created = await cliJson<{
      id: string
      config?: { command?: string; args?: string[] }
    }>(home, root, [
      'create',
      'mcp',
      'demo-mcp',
      '--command',
      'npx',
      '--arg',
      '-y',
      '--arg',
      '@demo/mcp-server',
    ])
    expect(created.id).toBe('demo-mcp')
    expect(created.config?.command).toBe('npx')
    expect(created.config?.args).toEqual(['-y', '@demo/mcp-server'])

    const removed = await cliJson<{ removed: boolean; key: string }>(
      home,
      root,
      ['remove', 'mcp:demo-mcp', '--yes'],
    )
    expect(removed).toEqual({ removed: true, key: 'mcp:demo-mcp' })
  })

  it('reflects sync-policy exclusions in status --json, scan --json, and inspect --json (including symlink metadata)', async () => {
    const home = await createSandboxHome(['cursor', 'antigravity'])
    const root = join(home, 'AgentWeave')
    const service = createService({ home, root })

    await service.run('save-resource', {
      resource: {
        kind: 'mcp',
        id: 'only-agy',
        name: 'only-agy',
        config: { command: 'npx', args: ['-y', 'only-agy'] },
      },
    })
    await cliJson(home, root, ['policy', 'only', 'mcp:only-agy', 'antigravity'])
    await cliJson(home, root, ['sync', '--all', '--apply', '--yes'])

    // status --json marks cursor as 'excluded', never 'missing' or 'synced', and strips base64 files by default
    await service.run('save-resource', {
      resource: {
        kind: 'skill',
        id: 'slim-check',
        name: 'slim-check',
        files: {
          'SKILL.md': Buffer.from(
            '---\nname: slim-check\ndescription: d\n---\nHello\n',
          ).toString('base64'),
        },
      },
    })
    const status = await cliJson<{
      resources: Array<{
        kind: string
        id: string
        files?: Record<string, string>
        fileCount?: number
      }>
      syncStatus: Array<{
        targetId: string
        statuses: Record<string, string>
      }>
      local: { missing: Array<{ targetId: string; key: string }> }
    }>(home, root, ['status'])
    const slimSkill = status.resources.find((r) => r.id === 'slim-check')
    expect(slimSkill?.files).toBeUndefined()
    expect(slimSkill?.fileCount).toBe(1)
    const agyStatus = status.syncStatus.find(
      (s) => s.targetId === 'antigravity',
    )
    const cursorStatus = status.syncStatus.find((s) => s.targetId === 'cursor')
    expect(agyStatus?.statuses['mcp:only-agy']).toBe('synced')
    expect(cursorStatus?.statuses['mcp:only-agy']).toBe('excluded')

    // status --json local.missing must not include policy-excluded target
    expect(
      status.local.missing.some(
        (m) => m.targetId === 'cursor' && m.key === 'mcp:only-agy',
      ),
    ).toBe(false)

    // Create a symlinked local skill outside store and verify inspect --json reports symlink metadata
    const externalDir = join(home, 'external-skill')
    await mkdir(externalDir, { recursive: true })
    await writeFile(
      join(externalDir, 'SKILL.md'),
      '---\nname: linked-skill\ndescription: linked\n---\nBody\n',
    )
    await mkdir(join(home, '.gemini/config/skills'), { recursive: true })
    await symlink(
      externalDir,
      join(home, '.gemini/config/skills/linked-skill'),
      process.platform === 'win32' ? 'junction' : undefined,
    )

    const inspected = await cliJson<{
      items: Array<{
        kind: string
        resourceId: string
        isSymlink?: boolean
        symlinkTarget?: string
      }>
      instructions: Array<{
        rawContent?: string
        personalContent?: string
        lineCount?: number
      }>
    }>(home, root, ['inspect'])
    const linked = inspected.items.find(
      (i) => i.kind === 'skill' && i.resourceId === 'linked-skill',
    )
    expect(linked?.isSymlink).toBe(true)
    expect(linked?.symlinkTarget).toContain('external-skill')
    // Slim output omits rawContent by default
    for (const inst of inspected.instructions) {
      expect(inst.rawContent).toBeUndefined()
      expect(inst.personalContent).toBeUndefined()
    }
  })

  it('defaults plugin cleanup to dry-run preview without hanging and updates rules import tags cleanly', async () => {
    const home = await createSandboxHome(['cursor'])
    const root = join(home, 'AgentWeave')

    // plugin cleanup without --apply/--yes returns dryRun: true cleanly in non-TTY
    const cleanupPreview = await cliJson<{
      dryRun: boolean
      items: unknown[]
    }>(home, root, ['plugin', 'cleanup'])
    expect(cleanupPreview.dryRun).toBe(true)
    expect(cleanupPreview.items).toEqual([])

    const cleanupApplied = await cliJson<{ dryRun: boolean }>(home, root, [
      'plugin',
      'cleanup',
      '--apply',
      '--yes',
    ])
    expect(cleanupApplied.dryRun).toBe(false)

    // create skill with existing YAML frontmatter does not produce duplicate frontmatter
    const fmFile = join(home, 'input-skill.md')
    await writeFile(
      fmFile,
      '---\nname: old\ndescription: old\n---\n\nActual body\n',
    )
    const createdSkill = await cliJson<{ files?: Record<string, string> }>(
      home,
      root,
      [
        'create',
        'skill',
        'dedup-skill',
        '--description',
        'Clean desc',
        '--file',
        fmFile,
      ],
    )
    const decodedSkill = Buffer.from(
      createdSkill.files?.['SKILL.md'] ?? '',
      'base64',
    ).toString('utf8')
    expect(decodedSkill.match(/^---$/gm)?.length).toBe(2)
    expect(decodedSkill).toContain('Actual body')

    // rules import --save replaces stale tags and reports overwritten: true on overwrite
    await cliJson(home, root, ['rules', 'set', '--text', 'Initial rules'])
    await mkdir(join(home, '.cursor/rules'), { recursive: true })
    await writeFile(
      join(home, '.cursor/rules/agentweave.mdc'),
      '---\nalwaysApply: true\n---\n\nCursor rules\n',
    )
    const imported = await cliJson<{
      saved: boolean
      overwritten: boolean
      resource: { tags?: string[] }
    }>(home, root, ['rules', 'import', 'cursor', '--save'])
    expect(imported.saved).toBe(true)
    expect(imported.overwritten).toBe(true)
    expect(imported.resource.tags).toEqual(['cursor'])

    // rules inspect --json is slim by default and includes full content with --raw
    const slimRules = await cliJson<{
      files: Array<{ rawContent?: string; lineCount?: number }>
    }>(home, root, ['rules', 'inspect'])
    expect(slimRules.files[0]?.rawContent).toBeUndefined()
    expect(typeof slimRules.files[0]?.lineCount).toBe('number')

    const rawRules = await cliJson<{
      files: Array<{ rawContent?: string }>
    }>(home, root, ['rules', 'inspect', '--raw'])
    expect(rawRules.files[0]?.rawContent).toContain('Cursor rules')
  })

  it('keeps GitHub release sourceId identical with/without default asset and resolves readable candidate IDs', () => {
    const idImplicit = buildGithubSourceId(
      'https://github.com/bosens-China/AgentWeave',
      { sourceMode: 'release' },
    )
    const idExplicitDefault = buildGithubSourceId(
      'https://github.com/bosens-China/AgentWeave',
      { sourceMode: 'release', asset: 'agentweave-dist.tar.gz' },
    )
    expect(idExplicitDefault).toBe(idImplicit)

    const candidates = [
      {
        id: 'abcdef1234567890',
        resource: { kind: 'plugin', id: 'agentweave' },
      },
      {
        id: '9876543210fedcba',
        resource: { kind: 'skill', id: 'demo-skill' },
      },
    ]
    expect(resolveCandidateById(candidates, 'abcdef1234567890').id).toBe(
      'abcdef1234567890',
    )
    expect(resolveCandidateById(candidates, 'abcdef12').id).toBe(
      'abcdef1234567890',
    )
    expect(resolveCandidateById(candidates, 'plugin:agentweave').id).toBe(
      'abcdef1234567890',
    )
    expect(resolveCandidateById(candidates, 'demo-skill').id).toBe(
      '9876543210fedcba',
    )
    expect(() => resolveCandidateById(candidates, 'missing')).toThrow(
      /abcdef12 \(plugin:agentweave\)/,
    )
  })

  it('emits warnings for unknown policy targets and unmatched removals', async () => {
    const home = await createSandboxHome(['cursor'])
    const root = join(home, 'AgentWeave')

    const res1 = await cliJson<{ warnings?: string[] }>(home, root, [
      'policy',
      'exclude',
      'cursor',
      'mcp:nonexistent',
    ])
    expect(res1.warnings?.some((w) => w.includes('mcp:nonexistent'))).toBe(true)

    const res2 = await cliJson<{ warnings?: string[] }>(home, root, [
      'policy',
      'exclude',
      'cursor',
      '--remove',
      'mcp:never-added',
    ])
    expect(res2.warnings?.some((w) => w.includes('未找到'))).toBe(true)

    const res3 = await cliJson<{ warnings?: string[] }>(home, root, [
      'policy',
      'exclude',
      'unknown-agent-xyz',
      'instructions',
    ])
    expect(res3.warnings?.some((w) => w.includes('unknown-agent-xyz'))).toBe(
      true,
    )
  })

  it('emits structured JSON error envelope and exits 1 when CLI binary fails with --json', async () => {
    const home = await createSandboxHome(['cursor'])
    const root = join(home, 'AgentWeave')

    let exitCode = 0
    let stdout = ''
    try {
      await execFileAsync(
        tsxBin,
        [cliEntry, '--root', root, 'remove', 'mcp:nope', '--json'],
        {
          env: {
            ...process.env,
            HOME: home,
            USERPROFILE: home,
            AGENTWEAVE_HOME: root,
          },
        },
      )
    } catch (err) {
      const e = err as { code?: number; stdout?: string }
      exitCode = e.code ?? 1
      stdout = e.stdout ?? ''
    }
    expect(exitCode).toBe(1)
    const payload = JSON.parse(stdout) as {
      ok: boolean
      error: { code: string; message: string; hint?: string }
    }
    expect(payload.ok).toBe(false)
    expect(payload.error.code).toBe('CONFIRMATION_REQUIRED')
    expect(payload.error.hint).toContain('--yes')
  })
})
