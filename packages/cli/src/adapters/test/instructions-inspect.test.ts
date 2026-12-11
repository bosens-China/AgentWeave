import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyCleanInstructionBlocks,
  inspectTargetInstructions,
  previewCleanInstructionBlocks,
} from '../instructions/inspect.js'
import { handleRulesCommand } from '../../commands/rules.js'
import type { CliContext } from '../../cli-io.js'
import { createService } from '../../service/index.js'
import { installFixtureAgents } from '../../test/installed-fixture.js'

const temps: string[] = []

afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

describe('platform instructions inspection and orphaned plugin block cleanup', () => {
  it('inspects real platform instruction files, classifies installed/disabled/orphaned plugin blocks, previews diff, and cleans safely', async () => {
    const home = await mkdtemp(join(tmpdir(), 'aw-instr-inspect-'))
    temps.push(home)
    const root = join(home, 'AgentWeave')

    await installFixtureAgents(home, 'codex', 'claude', 'pi')
    await mkdir(join(home, '.codex'), { recursive: true })
    await mkdir(join(home, '.claude/plugins'), { recursive: true })
    await mkdir(join(home, '.pi/agent'), { recursive: true })

    // Codex has an installed plugin `active-kit` and a disabled plugin `paused-kit`,
    // while `ghost-kit` was uninstalled natively outside AgentWeave!
    await writeFile(
      join(home, '.codex/config.toml'),
      [
        '[plugins."active-kit@local-market"]',
        'enabled = true',
        '',
        '[plugins."paused-kit@local-market"]',
        'enabled = false',
        '',
      ].join('\n'),
    )
    await writeFile(
      join(home, '.codex/AGENTS.md'),
      [
        '<!-- loci:start -->',
        'External tool note.',
        '<!-- loci:end -->',
        '<!-- agentweave:start -->',
        'My personal rule.',
        '<!-- agentweave:end -->',
        '<!-- agentweave:active-kit:start -->',
        'Active plugin rule.',
        '<!-- agentweave:active-kit:end -->',
        '<!-- agentweave:paused-kit:start -->',
        'Paused plugin rule.',
        '<!-- agentweave:paused-kit:end -->',
        '<!-- agentweave:ghost-kit:start -->',
        'Stale orphaned rule.',
        '<!-- agentweave:ghost-kit:end -->',
        '',
      ].join('\n'),
    )

    // Claude has only an orphaned block in CLAUDE.md (deleting it empties the file)
    await writeFile(
      join(home, '.claude/plugins/installed_plugins.json'),
      JSON.stringify({ plugins: {} }),
    )
    await writeFile(
      join(home, '.claude/CLAUDE.md'),
      [
        '<!-- agentweave:ghost-kit:start -->',
        'Claude ghost rule.',
        '<!-- agentweave:ghost-kit:end -->',
        '',
      ].join('\n'),
    )

    // 1. Inspect across detected platforms
    const inspected = await inspectTargetInstructions({
      home,
      repositoryRoot: root,
    })
    const codexFile = inspected.files.find(
      (f) => f.targetId === 'codex' && !f.isOverride,
    )
    expect(codexFile?.exists).toBe(true)
    expect(codexFile?.managed).toBe(true)
    expect(codexFile?.personalContent).toBe('My personal rule.')
    expect(
      codexFile?.pluginBlocks.map((b) => [b.pluginName, b.status]),
    ).toEqual([
      ['active-kit', 'installed'],
      ['paused-kit', 'disabled'],
      ['ghost-kit', 'orphaned'],
    ])

    const claudeFile = inspected.files.find((f) => f.targetId === 'claude')
    expect(claudeFile?.pluginBlocks).toHaveLength(1)
    expect(claudeFile?.pluginBlocks[0]).toMatchObject({
      pluginName: 'ghost-kit',
      status: 'orphaned',
    })

    // 2. Preview cleanup for orphaned blocks only
    const orphanItems = [
      {
        targetId: 'codex',
        path: join(home, '.codex/AGENTS.md'),
        blockId: 'agentweave:ghost-kit',
      },
      {
        targetId: 'claude',
        path: join(home, '.claude/CLAUDE.md'),
        blockId: 'agentweave:ghost-kit',
      },
    ]
    const preview = await previewCleanInstructionBlocks({
      home,
      repositoryRoot: root,
      items: orphanItems,
    })
    expect(preview.previews).toHaveLength(2)
    const codexPreview = preview.previews.find((p) => p.targetId === 'codex')!
    expect(codexPreview.willDeleteFile).toBe(false)
    expect(codexPreview.afterText).toContain('External tool note.')
    expect(codexPreview.afterText).toContain('My personal rule.')
    expect(codexPreview.afterText).toContain('Active plugin rule.')
    expect(codexPreview.afterText).not.toContain('Stale orphaned rule.')
    const claudePreview = preview.previews.find((p) => p.targetId === 'claude')!
    expect(claudePreview.willDeleteFile).toBe(true)

    // Rejects arbitrary path outside platform instruction paths
    await expect(
      previewCleanInstructionBlocks({
        home,
        repositoryRoot: root,
        items: [
          {
            targetId: 'codex',
            path: join(home, '.ssh/authorized_keys'),
            blockId: 'agentweave:ghost-kit',
          },
        ],
      }),
    ).rejects.toThrow('拒绝修改非平台全局规则路径')

    // 3. Raw import from unmanaged CLAUDE.md strips plugin blocks so personal rules aren't polluted
    const service = createService({ home, root })
    const imported = await service.run('read-target-instructions', {
      targetId: 'claude',
    })
    expect(imported.managed).toBe(false)
    expect(imported.content).toBe('')

    // 4. CLI `rules inspect` & `rules clean --apply` work end to end
    const printed: unknown[] = []
    const makeCtx = (values: CliContext['values']): CliContext => ({
      values,
      run: service.run,
      print: (value) => printed.push(value),
      question: vi.fn(),
      confirm: async () => true,
      chooseCandidates: vi.fn(),
      printPlan: vi.fn(),
    })

    await handleRulesCommand(['inspect'], makeCtx({ raw: true }))
    expect(String(printed.at(-1))).toContain('已卸载·残留')
    expect(String(printed.at(-1))).toContain('External tool note.')

    await handleRulesCommand(['clean'], makeCtx({}))
    expect(String(printed.at(-1))).toContain('预览模式')

    // Confirm returning false aborts clean without changing files
    await handleRulesCommand(['clean'], {
      ...makeCtx({ apply: true }),
      confirm: async () => false,
    })
    expect(String(printed.at(-1))).toContain('已取消清理')
    expect(await readFile(join(home, '.codex/AGENTS.md'), 'utf8')).toContain(
      'ghost-kit',
    )

    await handleRulesCommand(['clean'], makeCtx({ apply: true }))
    expect(String(printed.at(-1))).toContain('已清理 2 处残留规则区块')

    const codexAfter = await readFile(join(home, '.codex/AGENTS.md'), 'utf8')
    expect(codexAfter).toContain('External tool note.')
    expect(codexAfter).toContain('My personal rule.')
    expect(codexAfter).toContain('Active plugin rule.')
    expect(codexAfter).not.toContain('agentweave:ghost-kit')
    await expect(stat(join(home, '.claude/CLAUDE.md'))).rejects.toThrow()

    // Can also target an active plugin explicitly with --plugin
    await handleRulesCommand(
      ['clean', 'codex'],
      makeCtx({ apply: true, plugin: ['active-kit'] }),
    )
    expect(String(printed.at(-1))).toContain('已清理 1 处插件规则区块')
    expect(
      await readFile(join(home, '.codex/AGENTS.md'), 'utf8'),
    ).not.toContain('active-kit')

    // Re-running clean directly is idempotent
    const appliedAgain = await applyCleanInstructionBlocks({
      home,
      repositoryRoot: root,
      items: orphanItems,
    })
    expect(appliedAgain.cleaned).toEqual([])
  })
})
