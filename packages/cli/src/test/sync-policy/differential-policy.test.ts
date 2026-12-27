import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../../cli-runner.js'
import { createService } from '../../service/index.js'
import { installFixtureAgents } from '../installed-fixture.js'
import { readSyncPolicy, syncPolicyPath } from '../../central/sync-policy.js'

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

async function createSandboxHome({ targets }: { targets: string[] }) {
  const home = await mkdtemp(join(tmpdir(), 'agentweave-policy-'))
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

async function exists(path: string): Promise<boolean> {
  return Boolean(await lstat(path).catch(() => null))
}

describe('differential distribution policy (exclude / only / shared-skill split)', () => {
  it('manages store/sync-policy.json via CLI and guards unknown future versions', async () => {
    const home = await createSandboxHome({ targets: ['codex', 'cursor'] })
    const root = join(home, 'AgentWeave')

    // Initially empty
    expect(await cliJson(home, root, ['policy'])).toEqual({
      version: 1,
      targets: {},
      resources: {},
    })

    // Add exclude + only rules
    await cliJson(home, root, [
      'policy',
      'exclude',
      'cursor',
      'mcp:beta',
      'plugin:kit',
    ])
    const afterOnly = await cliJson(home, root, [
      'policy',
      'only',
      'skill:secret',
      'codex',
      'antigravity',
    ])
    expect(afterOnly).toEqual({
      version: 1,
      targets: { cursor: { exclude: ['mcp:beta', 'plugin:kit'] } },
      resources: { 'skill:secret': { only: ['antigravity', 'codex'] } },
      warnings: ['中央仓库当前不存在「skill:secret」，已预先写入限定规则'],
    })

    // Remove one exclude entry
    const afterRemove = await cliJson(home, root, [
      'policy',
      'exclude',
      'cursor',
      '--remove',
      'plugin:kit',
    ])
    expect(afterRemove).toEqual({
      version: 1,
      targets: { cursor: { exclude: ['mcp:beta'] } },
      resources: { 'skill:secret': { only: ['antigravity', 'codex'] } },
    })

    // Clear both -> store/sync-policy.json is deleted cleanly
    await cliJson(home, root, ['policy', 'exclude', 'cursor', '--clear'])
    await cliJson(home, root, ['policy', 'only', 'skill:secret', '--clear'])
    expect(await exists(syncPolicyPath(root))).toBe(false)

    // Future version (v2) must reject with upgrade hint
    await mkdir(join(root, 'store'), { recursive: true })
    await writeFile(
      syncPolicyPath(root),
      JSON.stringify({ version: 2, targets: {}, resources: {} }),
    )
    await expect(readSyncPolicy(root)).rejects.toThrow('请升级 AgentWeave')
  })

  it('filters MCP, plugins, and instructions by exclude/only and prunes newly excluded copies', async () => {
    const home = await createSandboxHome({
      targets: ['cursor', 'antigravity'],
    })
    const root = join(home, 'AgentWeave')
    const service = createService({ home, root })

    await service.run('save-resource', {
      resource: {
        kind: 'mcp',
        id: 'alpha',
        name: 'alpha',
        config: { command: 'npx', args: ['-y', 'alpha-mcp'] },
      },
    })
    await service.run('save-resource', {
      resource: {
        kind: 'mcp',
        id: 'beta',
        name: 'beta',
        config: { command: 'npx', args: ['-y', 'beta-mcp'] },
      },
    })
    await service.run('save-resource', {
      resource: {
        kind: 'plugin',
        id: 'kit',
        name: 'kit',
        format: 'portable',
        files: {
          'plugin.json': b64(
            JSON.stringify({ name: 'kit', version: '1.0.0', description: 'k' }),
          ),
          'skills/kit-hello/SKILL.md': b64(
            '---\nname: kit-hello\ndescription: hello\n---\nHello',
          ),
        },
      },
    })
    await service.run('save-resource', {
      resource: {
        kind: 'instructions',
        id: 'agents',
        name: 'AGENTS.md',
        text: 'Always be helpful.',
      },
    })

    // First sync everything to cursor + antigravity
    await cliJson(home, root, ['sync', '--all', '--apply', '--yes'])
    const cursorMcpBefore = JSON.parse(
      await readFile(join(home, '.cursor/mcp.json'), 'utf8'),
    )
    expect(Object.keys(cursorMcpBefore.mcpServers).sort()).toEqual([
      'alpha',
      'beta',
    ])
    expect(await exists(join(home, '.cursor/plugins/local/kit'))).toBe(true)
    expect(await exists(join(home, '.cursor/rules/agentweave.mdc'))).toBe(true)

    // Now exclude beta MCP & instructions on cursor, and restrict plugin:kit to antigravity only
    await cliJson(home, root, [
      'policy',
      'exclude',
      'cursor',
      'mcp:beta',
      'instructions',
    ])
    await cliJson(home, root, ['policy', 'only', 'plugin:kit', 'antigravity'])

    // sync never silently deletes; reports excluded items in untracked[]
    const syncPreview = await cliJson<
      Array<{
        targetId: string
        changes: unknown[]
        untracked?: Array<{ key: string; reason: string }>
      }>
    >(home, root, ['sync', '--all'])
    const cursorSync = syncPreview.find((p) => p.targetId === 'cursor')!
    expect(cursorSync.changes).toEqual([])
    expect(
      (cursorSync.untracked ?? []).map((u) => `${u.key}:${u.reason}`).sort(),
    ).toEqual([
      'instructions:agents:excluded',
      'mcp:beta:excluded',
      'plugin:kit:excluded',
    ])

    // prune previews and removes excluded items on cursor while preserving antigravity
    const prunePreview = await cliJson<{
      items: Array<{ targetId: string; key: string; reason: string }>
    }>(home, root, ['prune', '--all'])
    expect(
      prunePreview.items
        .map((i) => `${i.targetId}:${i.key}:${i.reason}`)
        .sort(),
    ).toEqual([
      'cursor:instructions:agents:excluded',
      'cursor:mcp:beta:excluded',
      'cursor:plugin:kit:excluded',
    ])

    await cliJson(home, root, ['prune', '--all', '--apply', '--yes'])

    // Verify cursor lost only excluded items, antigravity kept everything
    const cursorMcpAfter = JSON.parse(
      await readFile(join(home, '.cursor/mcp.json'), 'utf8'),
    )
    expect(Object.keys(cursorMcpAfter.mcpServers)).toEqual(['alpha'])
    expect(await exists(join(home, '.cursor/plugins/local/kit'))).toBe(false)
    expect(await exists(join(home, '.cursor/rules/agentweave.mdc'))).toBe(false)

    const agyMcpAfter = JSON.parse(
      await readFile(join(home, '.gemini/config/mcp_config.json'), 'utf8'),
    )
    expect(Object.keys(agyMcpAfter.mcpServers).sort()).toEqual([
      'alpha',
      'beta',
    ])
    expect(await exists(join(home, '.gemini/config/plugins/kit'))).toBe(true)
    expect(await exists(join(home, '.gemini/GEMINI.md'))).toBe(true)

    // Subsequent sync & prune are completely clean (idempotent)
    const afterSync = await cliJson<
      Array<{ changes: unknown[]; untracked?: unknown[] }>
    >(home, root, ['sync', '--all'])
    expect(
      afterSync.every((p) => !p.changes.length && !p.untracked?.length),
    ).toBe(true)
    const afterPrune = await cliJson<{ items: unknown[] }>(home, root, [
      'prune',
      '--all',
    ])
    expect(afterPrune.items).toEqual([])
  })

  it('automatically moves excluded shared-pool skills into allowed targets private dirs (Choice A)', async () => {
    const home = await createSandboxHome({
      targets: ['codex', 'cursor', 'antigravity'],
    })
    const root = join(home, 'AgentWeave')
    const service = createService({ home, root })

    await service.run('save-resource', {
      resource: {
        kind: 'skill',
        id: 'shared-all',
        name: 'shared-all',
        files: {
          'SKILL.md': b64(
            '---\nname: shared-all\ndescription: everywhere\n---\nBody A',
          ),
        },
      },
    })
    await service.run('save-resource', {
      resource: {
        kind: 'skill',
        id: 'codex-only-skill',
        name: 'codex-only-skill',
        files: {
          'SKILL.md': b64(
            '---\nname: codex-only-skill\ndescription: private\n---\nBody B',
          ),
        },
      },
    })

    // Sync before policy: both live in ~/.agents/skills/ and ~/.gemini/config/skills/
    await cliJson(home, root, ['sync', '--all', 'skill', '--apply', '--yes'])
    expect(await exists(join(home, '.agents/skills/shared-all/SKILL.md'))).toBe(
      true,
    )
    expect(
      await exists(join(home, '.agents/skills/codex-only-skill/SKILL.md')),
    ).toBe(true)
    expect(
      await exists(
        join(home, '.gemini/config/skills/codex-only-skill/SKILL.md'),
      ),
    ).toBe(true)

    // Restrict codex-only-skill to codex + antigravity (excludes cursor from shared pool!)
    await cliJson(home, root, [
      'policy',
      'exclude',
      'cursor',
      'skill:codex-only-skill',
    ])

    // Sync moves codex-only-skill into ~/.codex/skills/ (NOT ~/.cursor/skills/) and flags ~/.agents/skills/ copy as excluded
    await cliJson(home, root, ['sync', '--all', 'skill', '--apply', '--yes'])
    expect(
      await exists(join(home, '.codex/skills/codex-only-skill/SKILL.md')),
    ).toBe(true)
    expect(
      await exists(join(home, '.cursor/skills/codex-only-skill/SKILL.md')),
    ).toBe(false)
    expect(await exists(join(home, '.agents/skills/shared-all/SKILL.md'))).toBe(
      true,
    )

    // Prune cleans the shared pool copy while preserving codex private copy & antigravity copy
    const prunePreview = await cliJson<{
      items: Array<{
        key: string
        reason: string
        shared?: boolean
        path: string
      }>
    }>(home, root, ['prune', '--all', '--kind', 'skill'])
    expect(prunePreview.items).toHaveLength(1)
    expect(prunePreview.items[0]).toMatchObject({
      key: 'skill:codex-only-skill',
      reason: 'excluded',
      shared: true,
    })

    await cliJson(home, root, [
      'prune',
      '--all',
      '--kind',
      'skill',
      '--apply',
      '--yes',
    ])
    expect(
      await exists(join(home, '.agents/skills/codex-only-skill/SKILL.md')),
    ).toBe(false)
    expect(
      await exists(join(home, '.codex/skills/codex-only-skill/SKILL.md')),
    ).toBe(true)
    expect(
      await exists(
        join(home, '.gemini/config/skills/codex-only-skill/SKILL.md'),
      ),
    ).toBe(true)
    expect(await exists(join(home, '.agents/skills/shared-all/SKILL.md'))).toBe(
      true,
    )

    // Fully idempotent after sync + prune
    const finalSync = await cliJson<
      Array<{ changes: unknown[]; untracked?: unknown[] }>
    >(home, root, ['sync', '--all', 'skill'])
    expect(
      finalSync.every((p) => !p.changes.length && !p.untracked?.length),
    ).toBe(true)
    const finalPrune = await cliJson<{ items: unknown[] }>(home, root, [
      'prune',
      '--all',
      '--kind',
      'skill',
    ])
    expect(finalPrune.items).toEqual([])
  })
})
