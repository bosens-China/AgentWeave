import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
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

  it('discovers panoramic always-on extraRuleFiles, pluginRuleFiles, and lineCount/byteLength in both JSON and text output', async () => {
    const home = await mkdtemp(join(tmpdir(), 'aw-rules-panoramic-'))
    temps.push(home)
    const root = join(home, 'AgentWeave')

    await installFixtureAgents(home, 'codex', 'cursor', 'agy', 'pi')
    await mkdir(join(home, '.codex'), { recursive: true })
    await mkdir(join(home, '.cursor/rules'), { recursive: true })
    await mkdir(join(home, '.cursor/plugins/local/cursor-kit/rules'), {
      recursive: true,
    })
    await mkdir(join(home, '.cursor/plugins/local/cursor-kit/.cursor-plugin'), {
      recursive: true,
    })
    await mkdir(join(home, '.gemini/config/plugins/agy-kit/rules'), {
      recursive: true,
    })
    await mkdir(join(home, '.gemini/config/plugins/paused-agy/rules'), {
      recursive: true,
    })
    await mkdir(join(home, '.pi/agent'), { recursive: true })

    // 1. Codex: primary AGENTS.md + unmanaged AGENTS.override.md (goes to extraRuleFiles)
    const codexAgents =
      '<!-- agentweave:start -->\nCore rule.\n<!-- agentweave:end -->\n'
    const codexOverride = 'Always prefer concise answers.\nLine 2.\n'
    await writeFile(join(home, '.codex/AGENTS.md'), codexAgents)
    await writeFile(join(home, '.codex/AGENTS.override.md'), codexOverride)

    // 2. Pi: managed AGENTS.override.md stays in files[] with isOverride: true
    await writeFile(
      join(home, '.pi/agent/AGENTS.override.md'),
      '<!-- agentweave:start -->\nManaged override.\n<!-- agentweave:end -->\n',
    )

    // 3. Cursor: managed agentweave.mdc + extra alwaysApply:true + plain no-globs + scoped globs (excluded) + broken symlink (tolerated)
    await writeFile(
      join(home, '.cursor/rules/agentweave.mdc'),
      '---\ndescription: Managed\nalwaysApply: true\n---\n\n<!-- agentweave:start -->\nGlobal\n<!-- agentweave:end -->\n',
    )
    const context7Rule =
      '---\ndescription: Always query context7\nalwaysApply: true\n---\n\nUse context7 MCP.\n'
    await writeFile(join(home, '.cursor/rules/context7.mdc'), context7Rule)
    await writeFile(
      join(home, '.cursor/rules/plain.mdc'),
      '---\ndescription: Plain rule without globs\n---\n\nAlways active.\n',
    )
    await writeFile(
      join(home, '.cursor/rules/ts-scoped.mdc'),
      '---\ndescription: TS only\nglobs: "**/*.ts"\nalwaysApply: false\n---\n\nTS guidance.\n',
    )
    await writeFile(
      join(home, '.cursor/rules/glob-only.mdc'),
      '---\nglobs: "*.py"\n---\n\nPython guidance.\n',
    )
    await symlink(
      join(home, 'nonexistent-rule.mdc'),
      join(home, '.cursor/rules/broken.mdc'),
    )

    // 4. Cursor plugin standalone rules
    await writeFile(
      join(home, '.cursor/plugins/local/cursor-kit/.cursor-plugin/plugin.json'),
      JSON.stringify({ name: 'cursor-kit' }),
    )
    await writeFile(
      join(home, '.cursor/plugins/local/cursor-kit/rules/always.mdc'),
      '---\ndescription: Cursor plugin always rule\nalwaysApply: true\n---\n\nAlways on.\n',
    )
    await writeFile(
      join(home, '.cursor/plugins/local/cursor-kit/rules/scoped.mdc'),
      '---\nglobs: "**/*.tsx"\nalwaysApply: false\n---\n\nReact rule.\n',
    )

    // 5. Antigravity global GEMINI.md + active & disabled plugin standalone rules
    await writeFile(join(home, '.gemini/GEMINI.md'), 'Antigravity base rule.\n')
    await writeFile(
      join(home, '.gemini/config/plugins/agy-kit/plugin.json'),
      JSON.stringify({ name: 'agy-kit' }),
    )
    await writeFile(
      join(home, '.gemini/config/plugins/agy-kit/rules/always.md'),
      '---\ntrigger: always_on\ndescription: Agy always rule\n---\n\nAlways apply in Agy.\n',
    )
    await writeFile(
      join(home, '.gemini/config/plugins/agy-kit/rules/glob-rule.md'),
      '---\ntrigger: glob\nglobs: "*.dart"\n---\n\nDart rule.\n',
    )
    await writeFile(
      join(home, '.gemini/config/plugins/paused-agy/plugin.json'),
      JSON.stringify({ name: 'paused-agy', disabled: true }),
    )
    await writeFile(
      join(home, '.gemini/config/plugins/paused-agy/rules/paused.md'),
      'Paused plugin rule.\n',
    )
    await symlink(
      join(home, 'nonexistent-plugin'),
      join(home, '.gemini/config/plugins/broken-plugin'),
    )

    // Inspect via core helper
    const inspected = await inspectTargetInstructions({
      home,
      repositoryRoot: root,
    })

    // files[] carries lineCount & byteLength; unmanaged Codex override is NOT duplicated in files[]
    const codexMain = inspected.files.find(
      (f) => f.targetId === 'codex' && f.path.endsWith('AGENTS.md'),
    )
    expect(codexMain?.lineCount).toBe(4)
    expect(codexMain?.byteLength).toBe(Buffer.byteLength(codexAgents, 'utf8'))
    expect(
      inspected.files.find(
        (f) => f.targetId === 'codex' && f.path.endsWith('AGENTS.override.md'),
      ),
    ).toBeUndefined()

    // Managed Pi override stays in files[] and is NOT in extraRuleFiles[]
    expect(
      inspected.files.find((f) => f.targetId === 'pi' && f.isOverride === true),
    ).toBeDefined()
    expect(
      inspected.extraRuleFiles.find((e) => e.targetId === 'pi'),
    ).toBeUndefined()

    // extraRuleFiles includes Codex AGENTS.override.md + Cursor context7.mdc + plain.mdc (excludes managed & scoped .mdc)
    expect(
      inspected.extraRuleFiles.map((e) => [e.targetId, e.kind, e.path]),
    ).toEqual([
      ['codex', 'override', join(home, '.codex/AGENTS.override.md')],
      ['cursor', 'cursor-rule', join(home, '.cursor/rules/context7.mdc')],
      ['cursor', 'cursor-rule', join(home, '.cursor/rules/plain.mdc')],
    ])
    const context7Entry = inspected.extraRuleFiles.find((e) =>
      e.path.endsWith('context7.mdc'),
    )
    expect(context7Entry).toMatchObject({
      alwaysApply: true,
      description: 'Always query context7',
      byteLength: Buffer.byteLength(context7Rule, 'utf8'),
    })
    expect(context7Entry?.lineCount).toBeGreaterThan(0)

    // pluginRuleFiles discovers Cursor & Antigravity standalone plugin rules with accurate status & alwaysApply
    expect(
      inspected.pluginRuleFiles.map((r) => [
        r.targetId,
        r.pluginName,
        r.relativePath,
        r.status,
        r.alwaysApply,
      ]),
    ).toEqual([
      ['cursor', 'cursor-kit', 'rules/always.mdc', 'installed', true],
      ['cursor', 'cursor-kit', 'rules/scoped.mdc', 'installed', false],
      ['antigravity', 'agy-kit', 'rules/always.md', 'installed', true],
      ['antigravity', 'agy-kit', 'rules/glob-rule.md', 'installed', false],
      ['antigravity', 'paused-agy', 'rules/paused.md', 'disabled', true],
    ])
    for (const rule of inspected.pluginRuleFiles) {
      expect(rule.lineCount).toBeGreaterThan(0)
      expect(rule.byteLength).toBeGreaterThan(0)
    }

    // CLI `rules inspect --json` (slim by default) vs `--raw` vs human text output
    const service = createService({ home, root })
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

    await handleRulesCommand(['inspect'], makeCtx({ json: true }))
    const slimJson = printed.at(-1) as {
      files: Array<Record<string, unknown>>
      extraRuleFiles: Array<Record<string, unknown>>
      pluginRuleFiles: Array<Record<string, unknown>>
    }
    expect(slimJson.extraRuleFiles).toHaveLength(3)
    expect(slimJson.pluginRuleFiles).toHaveLength(5)
    for (const entry of [
      ...slimJson.files,
      ...slimJson.extraRuleFiles,
      ...slimJson.pluginRuleFiles,
    ]) {
      expect(entry.rawContent).toBeUndefined()
      expect(typeof entry.lineCount).toBe('number')
      expect(typeof entry.byteLength).toBe('number')
    }

    await handleRulesCommand(['inspect'], makeCtx({ json: true, raw: true }))
    const rawJson = printed.at(-1) as {
      extraRuleFiles: Array<{ path: string; rawContent?: string }>
      pluginRuleFiles: Array<{ relativePath: string; rawContent?: string }>
    }
    expect(
      rawJson.extraRuleFiles.find((e) => e.path.endsWith('context7.mdc'))
        ?.rawContent,
    ).toContain('Use context7 MCP.')
    expect(
      rawJson.pluginRuleFiles.find((r) => r.relativePath === 'rules/always.md')
        ?.rawContent,
    ).toContain('Always apply in Agy.')

    await handleRulesCommand(['inspect'], makeCtx({}))
    const textOutput = String(printed.at(-1))
    expect(textOutput).toContain('额外常驻规则（未受 AgentWeave 托管）：')
    expect(textOutput).toContain('context7.mdc')
    expect(textOutput).toContain('AGENTS.override.md')
    expect(textOutput).toContain('插件独立规则文件：')
    expect(textOutput).toContain('agy-kit/rules/always.md')
    expect(textOutput).toContain('cursor-kit/rules/always.mdc')
    expect(textOutput).toContain('插件已停用')
  })
})
