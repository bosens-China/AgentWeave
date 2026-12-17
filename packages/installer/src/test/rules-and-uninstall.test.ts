import { buildPluginProject } from '@agentweave/core'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runInstallerCli, runUninstallCli } from '../cli.js'
import { installFromBuildManifest } from '../execute.js'
import { inspectInstalledPluginTargets, uninstallPlugin } from '../uninstall.js'

const temps: string[] = []

afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

async function installFakeNativeClis(home: string): Promise<void> {
  const binDir = join(home, 'bin')
  await mkdir(binDir, { recursive: true })

  const writeShim = async (name: string, script: string) => {
    if (process.platform === 'win32') {
      const jsPath = join(binDir, `${name}-fake.cjs`)
      await writeFile(jsPath, script.replace(/^#![^\n]*\n/, ''), 'utf8')
      await writeFile(
        join(binDir, `${name}.cmd`),
        `@echo off\r\n"${process.execPath}" "%~dp0${name}-fake.cjs" %*\r\n`,
        'utf8',
      )
      return
    }
    const binPath = join(binDir, name)
    await writeFile(binPath, script, 'utf8')
    await chmod(binPath, 0o755)
  }

  // Fake codex CLI that manages config.toml [plugins."<id>"] sections
  const codexScript = `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const root = process.env.CODEX_HOME || path.join(process.env.HOME, '.codex')
const cfgPath = path.join(root, 'config.toml')
fs.mkdirSync(root, { recursive: true })
const readCfg = () => (fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : '')
const removeSection = (text, header) => {
  const lines = text.split(/\\r?\\n/)
  const out = []
  let skipping = false
  for (const line of lines) {
    if (/^\\s*\\[/.test(line)) skipping = line.trim() === header
    if (!skipping) out.push(line)
  }
  return out.join('\\n').replace(/\\n{3,}/g, '\\n\\n').trimEnd() + '\\n'
}
if (args[0] === 'plugin' && args[1] === 'add') {
  const id = args[2]
  let cfg = removeSection(readCfg(), '[plugins."' + id + '"]')
  cfg += '\\n[plugins."' + id + '"]\\nenabled = true\\n'
  fs.writeFileSync(cfgPath, cfg)
} else if (args[0] === 'plugin' && args[1] === 'remove') {
  const id = args[2]
  fs.writeFileSync(cfgPath, removeSection(readCfg(), '[plugins."' + id + '"]'))
}
`
  await writeShim('codex', codexScript)

  // Fake claude CLI that manages plugins/installed_plugins.json
  const claudeScript = `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const root = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude')
const regPath = path.join(root, 'plugins/installed_plugins.json')
fs.mkdirSync(path.dirname(regPath), { recursive: true })
const readReg = () => {
  if (!fs.existsSync(regPath)) return { plugins: {} }
  return JSON.parse(fs.readFileSync(regPath, 'utf8'))
}
if (args[0] === 'plugin' && args[1] === 'install') {
  const id = args[2]
  const reg = readReg()
  reg.plugins[id] = [{ scope: 'user' }]
  fs.writeFileSync(regPath, JSON.stringify(reg, null, 2) + '\\n')
} else if (args[0] === 'plugin' && args[1] === 'uninstall') {
  const id = args[2]
  const reg = readReg()
  delete reg.plugins[id]
  fs.writeFileSync(regPath, JSON.stringify(reg, null, 2) + '\\n')
}
`
  await writeShim('claude', claudeScript)
}

describe('@agentweave/install rules fallback blocks, upgrade cleanup, and adapter-driven uninstall', () => {
  it('writes plugin rule blocks on Codex/Claude/Pi, cleans stale blocks on upgrade, and uninstalls cleanly across all 5 adapters', async () => {
    const dir = await makeTempDir('aw-inst-rules-')
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')

    await installFakeNativeClis(home)
    await mkdir(join(home, '.codex'), { recursive: true })
    await mkdir(join(home, '.claude'), { recursive: true })
    await mkdir(join(home, '.cursor'), { recursive: true })
    await mkdir(join(home, '.gemini/config'), { recursive: true })
    await mkdir(join(home, '.pi/agent'), { recursive: true })

    // Existing personal global instructions must remain untouched
    await writeFile(
      join(home, '.codex/AGENTS.md'),
      '<!-- agentweave:start -->\nPersonal global rule.\n<!-- agentweave:end -->\n',
    )
    await writeFile(join(home, '.claude/CLAUDE.md'), '# My Claude Notes\n')

    // Build v1 with 2 rule files + 1 skill + 1 MCP
    await mkdir(join(repo, 'agentweave/skills/review'), { recursive: true })
    await mkdir(join(repo, 'agentweave/rules'), { recursive: true })
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'team-kit', version: '1.0.0' }),
    )
    await writeFile(
      join(repo, 'agentweave/skills/review/SKILL.md'),
      '---\nname: review\ndescription: Review\n---\nCheck diffs.\n',
    )
    await writeFile(
      join(repo, 'agentweave/mcp.json'),
      JSON.stringify({
        mcpServers: { docs: { url: 'https://docs.example.test/mcp' } },
      }),
    )
    await writeFile(
      join(repo, 'agentweave/rules/a-style.md'),
      '<!-- agentweave:cursor\nglobs: "**/*.ts"\nalwaysApply: false\n-->\n\nPrefer pure functions.\n',
    )
    await writeFile(
      join(repo, 'agentweave/rules/b-tests.md'),
      'Always add tests.\n',
    )

    await buildPluginProject({
      from: repo,
      outDir: 'dist',
      targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi'],
    })

    // 1. Install v1 across all 5 platforms
    const installed = await runInstallerCli({
      argv: [repo, '-t', 'codex,claude,cursor,antigravity,pi', '--yes'],
      home,
      interactive: false,
      log: () => {},
    })
    expect(installed?.results.map((r) => r.targetId)).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
      'pi',
    ])
    for (const targetResult of installed?.results ?? []) {
      expect(targetResult.warnings).toEqual([])
    }
    const piOwnership = JSON.parse(
      await readFile(
        join(
          home,
          '.pi/agent/agentweave-packages/team-kit/.agentweave-package.json',
        ),
        'utf8',
      ),
    ) as { id: string; managedBy: string; mcpServers: string[] }
    expect(piOwnership.mcpServers).toEqual(['docs'])

    // Codex got personal block preserved + plugin block appended (no cursor comment)
    const codexAgents = await readFile(join(home, '.codex/AGENTS.md'), 'utf8')
    expect(codexAgents).toContain('Personal global rule.')
    expect(codexAgents).toContain('<!-- agentweave:team-kit:start -->')
    expect(codexAgents).toContain('## a-style.md\nPrefer pure functions.')
    expect(codexAgents).toContain('## b-tests.md\nAlways add tests.')
    expect(codexAgents).not.toContain('agentweave:cursor')

    // Claude got its plugin block appended without clobbering user notes
    const claudeMd = await readFile(join(home, '.claude/CLAUDE.md'), 'utf8')
    expect(claudeMd).toContain('# My Claude Notes')
    expect(claudeMd).toContain('<!-- agentweave:team-kit:start -->')
    expect(claudeMd).toContain('## a-style.md\nPrefer pure functions.')

    // Pi got local package + settings.json + AGENTS.md plugin block
    const piAgents = await readFile(join(home, '.pi/agent/AGENTS.md'), 'utf8')
    expect(piAgents).toContain('<!-- agentweave:team-kit:start -->')

    // Cursor & Antigravity did NOT get duplicate global instruction blocks
    await expect(
      stat(join(home, '.cursor/rules/agentweave.mdc')),
    ).rejects.toThrow()
    await expect(stat(join(home, '.gemini/GEMINI.md'))).rejects.toThrow()

    // 2. Upgrade to v2 with rules removed -> stale plugin blocks are cleaned automatically
    await rm(join(repo, 'agentweave/rules'), { recursive: true, force: true })
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'team-kit', version: '2.0.0' }),
    )
    await buildPluginProject({
      from: repo,
      outDir: 'dist',
      targets: ['codex', 'claude', 'pi'],
    })
    await runInstallerCli({
      argv: [repo, '-t', 'codex,claude,pi', '--yes'],
      home,
      interactive: false,
      log: () => {},
    })

    const codexAfterUpgrade = await readFile(
      join(home, '.codex/AGENTS.md'),
      'utf8',
    )
    expect(codexAfterUpgrade).toContain('Personal global rule.')
    expect(codexAfterUpgrade).not.toContain('agentweave:team-kit')
    const claudeAfterUpgrade = await readFile(
      join(home, '.claude/CLAUDE.md'),
      'utf8',
    )
    expect(claudeAfterUpgrade).toContain('# My Claude Notes')
    expect(claudeAfterUpgrade).not.toContain('agentweave:team-kit')
    // Pi AGENTS.md became empty after removing the only block -> file deleted
    await expect(stat(join(home, '.pi/agent/AGENTS.md'))).rejects.toThrow()

    // Re-add a single rule (v3) so we can verify uninstall removes both plugin + rule block!
    await mkdir(join(repo, 'agentweave/rules'), { recursive: true })
    await writeFile(join(repo, 'agentweave/rules/only.md'), 'Single rule.\n')
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'team-kit', version: '3.0.0' }),
    )
    await buildPluginProject({
      from: repo,
      outDir: 'dist',
      targets: ['codex', 'claude', 'pi'],
    })
    await runInstallerCli({
      argv: [repo, '-t', 'codex,claude,pi', '--yes'],
      home,
      interactive: false,
      log: () => {},
    })
    const codexV3 = await readFile(join(home, '.codex/AGENTS.md'), 'utf8')
    expect(codexV3).toContain(
      '<!-- agentweave:team-kit:start -->\nSingle rule.\n<!-- agentweave:team-kit:end -->',
    )
    expect(codexV3).not.toContain('## only.md')

    // 3. Read-only inspect emits no uninstall warnings even when Pi mcp.json exists
    const inspected = await inspectInstalledPluginTargets({
      pluginName: 'team-kit',
      home,
    })
    expect(inspected.filter((r) => r.found).map((r) => r.targetId)).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
      'pi',
    ])
    for (const item of inspected) {
      expect(item.warnings).toEqual([])
    }

    // 4. Dry-run uninstall detects all 5 platforms and names Pi's unpacked MCP
    const dryUninstall = await runUninstallCli({
      argv: ['uninstall', 'team-kit', '--all', '--dry-run'],
      home,
      interactive: false,
      log: () => {},
    })
    expect(
      dryUninstall?.results.filter((r) => r.found).map((r) => r.targetId),
    ).toEqual(['codex', 'claude', 'cursor', 'antigravity', 'pi'])
    const dryPi = dryUninstall?.results.find((r) => r.targetId === 'pi')
    expect(dryPi?.warnings).toEqual([
      '该插件曾拆包写入 ~/.pi/agent/mcp.json（docs），请按需手动检查并移除对应 MCP 项',
    ])

    // 5. Real uninstall across all 5 platforms via adapter uninstall hooks
    const uninstalled = await uninstallPlugin({
      pluginName: 'team-kit',
      home,
      dryRun: false,
    })
    expect(
      uninstalled.results.filter((r) => r.found).map((r) => r.targetId),
    ).toEqual(['codex', 'claude', 'cursor', 'antigravity', 'pi'])

    // Verify every platform is cleanly stripped while personal data stays intact
    const codexFinal = await readFile(join(home, '.codex/AGENTS.md'), 'utf8')
    expect(codexFinal).toContain('Personal global rule.')
    expect(codexFinal).not.toContain('agentweave:team-kit')
    expect(
      await readFile(join(home, '.codex/config.toml'), 'utf8'),
    ).not.toContain('team-kit@')

    const claudeFinal = await readFile(join(home, '.claude/CLAUDE.md'), 'utf8')
    expect(claudeFinal).toContain('# My Claude Notes')
    expect(claudeFinal).not.toContain('agentweave:team-kit')
    expect(
      JSON.parse(
        await readFile(
          join(home, '.claude/plugins/installed_plugins.json'),
          'utf8',
        ),
      ).plugins,
    ).toEqual({})

    await expect(
      stat(join(home, '.cursor/plugins/local/team-kit')),
    ).rejects.toThrow()
    await expect(
      stat(join(home, '.gemini/config/plugins/team-kit')),
    ).rejects.toThrow()
    await expect(
      stat(join(home, '.pi/agent/agentweave-packages/team-kit')),
    ).rejects.toThrow()
    expect(
      JSON.parse(await readFile(join(home, '.pi/agent/settings.json'), 'utf8'))
        .packages,
    ).toEqual([])
    await expect(stat(join(home, '.pi/agent/AGENTS.md'))).rejects.toThrow()
  }, 15_000)

  it('normalizes uppercase plugin names for rule blocks and rejects tampered blockId in manifest', async () => {
    const repo = await makeTempDir('aw-upper-repo-')
    const home = await makeTempDir('aw-upper-home-')
    await mkdir(join(repo, 'agentweave/skills/hello'), { recursive: true })
    await mkdir(join(repo, 'agentweave/rules'), { recursive: true })
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'MyPlugin', version: '1.0.0' }),
    )
    await writeFile(
      join(repo, 'agentweave/skills/hello/SKILL.md'),
      '---\nname: hello\ndescription: Hi\n---\nHi\n',
    )
    await writeFile(join(repo, 'agentweave/rules/base.md'), 'Be concise.\n')

    const manifest = await buildPluginProject({
      from: repo,
      outDir: 'dist',
      targets: ['pi'],
    })
    await installFromBuildManifest({
      buildDir: join(repo, 'dist'),
      manifest,
      targets: ['pi'],
      home,
    })
    const piAgents = await readFile(join(home, '.pi/agent/AGENTS.md'), 'utf8')
    expect(piAgents).toContain('<!-- agentweave:myplugin:start -->')

    // Tampered blockId attempting to overwrite personal block must be rejected
    const tampered = structuredClone(manifest)
    const blockStep = tampered.targets[0].install?.steps.find(
      (step) => step.type === 'upsert-instruction-block',
    )
    expect(blockStep).toBeDefined()
    if (blockStep && blockStep.type === 'upsert-instruction-block') {
      blockStep.blockId = 'agentweave'
    }
    await expect(
      installFromBuildManifest({
        buildDir: join(repo, 'dist'),
        manifest: tampered,
        targets: ['pi'],
        home,
      }),
    ).rejects.toThrow('不匹配')
  })

  it('keeps inspect silent on unrelated Pi mcp.json / missing native CLI and suppresses legacy auto-adaptation warnings', async () => {
    const dir = await makeTempDir('aw-clean-warnings-')
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')

    await mkdir(join(home, '.pi/agent'), { recursive: true })
    await mkdir(join(home, '.codex'), { recursive: true })
    // Unrelated ~/.pi/agent/mcp.json owned by another tool
    await writeFile(
      join(home, '.pi/agent/mcp.json'),
      JSON.stringify({
        mcpServers: { unrelated: { url: 'https://other.example.test/mcp' } },
      }),
    )
    // Pre-existing Codex native plugin without codex binary in PATH
    await writeFile(
      join(home, '.codex/config.toml'),
      '[plugins."loci@agentweave-loci"]\nenabled = true\n',
    )

    // Plugin without mcp.json (only skill + rule)
    await mkdir(join(repo, 'agentweave/skills/use-loci'), { recursive: true })
    await mkdir(join(repo, 'agentweave/rules'), { recursive: true })
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'loci', version: '1.0.0' }),
    )
    await writeFile(
      join(repo, 'agentweave/skills/use-loci/SKILL.md'),
      '---\nname: use-loci\ndescription: Loci\n---\nUse loci.\n',
    )
    await writeFile(join(repo, 'agentweave/rules/loci.md'), 'Use loci docs.\n')

    const manifest = await buildPluginProject({
      from: repo,
      outDir: 'dist',
      targets: ['pi'],
    })
    expect(manifest.targets[0].warnings).toEqual([])

    // Simulate legacy build manifest that still carried the old future-tense warning
    const legacyManifest = structuredClone(manifest)
    legacyManifest.targets[0].warnings = [
      'loci → Pi：该平台不支持插件级规则，插件包不含 rules（loci.md），将在安装时写入全局规则区块',
    ]
    const installResult = await installFromBuildManifest({
      buildDir: join(repo, 'dist'),
      manifest: legacyManifest,
      targets: ['pi'],
      home,
    })
    expect(installResult.results[0].warnings).toEqual([])

    // Read-only inspect must not emit Pi mcp.json or missing-codex-CLI uninstall warnings
    const inspected = await inspectInstalledPluginTargets({
      pluginName: 'loci',
      targets: ['pi', 'codex'],
      home,
    })
    expect(
      inspected.map((item) => ({
        id: item.targetId,
        found: item.found,
        warnings: item.warnings,
      })),
    ).toEqual([
      { id: 'pi', found: true, warnings: [] },
      { id: 'codex', found: true, warnings: [] },
    ])

    // Uninstalling Pi plugin that never wrote MCP must not emit MCP warning even though mcp.json exists
    const piUninstall = await uninstallPlugin({
      pluginName: 'loci',
      targets: ['pi'],
      home,
      dryRun: false,
    })
    expect(piUninstall.results[0].found).toBe(true)
    expect(piUninstall.results[0].warnings).toEqual([])

    // Dry-run uninstall on Codex without codex CLI SHOULD still warn the user before uninstalling
    const codexDryUninstall = await uninstallPlugin({
      pluginName: 'loci',
      targets: ['codex'],
      home,
      dryRun: true,
    })
    expect(codexDryUninstall.results[0].found).toBe(true)
    expect(
      codexDryUninstall.results[0].warnings.some((w) =>
        w.includes('未在 PATH 中找到 codex 命令'),
      ),
    ).toBe(true)
  })

  it('retains historical Pi MCP names across upgrades, suppresses cleared/empty mcp.json warnings, preserves legacy fallback, and keeps JSONC strings intact', async () => {
    const dir = await makeTempDir('aw-pi-mcp-upgrade-')
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')

    await mkdir(join(home, '.pi/agent'), { recursive: true })
    await writeFile(
      join(home, '.pi/agent/settings.json'),
      JSON.stringify(
        {
          note: 'keep ,] and ,} inside string',
          packages: [],
        },
        null,
        2,
      ) + '\n',
    )

    // v1: skill + MCP (`docs`)
    await mkdir(join(repo, 'agentweave/skills/use-docs'), { recursive: true })
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'doc-kit', version: '1.0.0' }),
    )
    await writeFile(
      join(repo, 'agentweave/skills/use-docs/SKILL.md'),
      '---\nname: use-docs\ndescription: Docs\n---\nUse docs.\n',
    )
    await writeFile(
      join(repo, 'agentweave/mcp.json'),
      JSON.stringify({
        mcpServers: { docs: { url: 'https://docs.example.test/mcp' } },
      }),
    )

    const v1Manifest = await buildPluginProject({
      from: repo,
      outDir: 'dist-v1',
      targets: ['pi'],
    })
    // Simulate legacy manifest carrying Pi MCP unpack future-tense notice
    const legacyV1 = structuredClone(v1Manifest)
    legacyV1.targets[0].warnings = [
      'doc-kit → Pi：Pi 本地包不含 MCP，同步时将自动拆包写入 ~/.pi/agent/mcp.json',
    ]
    const v1Install = await installFromBuildManifest({
      buildDir: join(repo, 'dist-v1'),
      manifest: legacyV1,
      targets: ['pi'],
      home,
    })
    expect(v1Install.results[0].warnings).toEqual([])

    // v2: MCP removed from plugin, while `docs` remains in ~/.pi/agent/mcp.json
    await rm(join(repo, 'agentweave/mcp.json'))
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'doc-kit', version: '2.0.0' }),
    )
    const v2Manifest = await buildPluginProject({
      from: repo,
      outDir: 'dist-v2',
      targets: ['pi'],
    })
    await installFromBuildManifest({
      buildDir: join(repo, 'dist-v2'),
      manifest: v2Manifest,
      targets: ['pi'],
      home,
    })

    // Dry-run uninstall must still remind about leftover `docs` from v1
    const dryWithLeftover = await uninstallPlugin({
      pluginName: 'doc-kit',
      targets: ['pi'],
      home,
      dryRun: true,
    })
    expect(dryWithLeftover.results[0].warnings).toEqual([
      '该插件曾拆包写入 ~/.pi/agent/mcp.json（docs），请按需手动检查并移除对应 MCP 项',
    ])

    // Once user empties ~/.pi/agent/mcp.json to `{}` (no mcpServers key), uninstall stays silent
    await writeFile(join(home, '.pi/agent/mcp.json'), '{}\n')
    const realUninstall = await uninstallPlugin({
      pluginName: 'doc-kit',
      targets: ['pi'],
      home,
      dryRun: false,
    })
    expect(realUninstall.results[0].warnings).toEqual([])
    const settingsAfter = JSON.parse(
      await readFile(join(home, '.pi/agent/settings.json'), 'utf8'),
    ) as { note: string; packages: unknown[] }
    expect(settingsAfter.note).toBe('keep ,] and ,} inside string')
    expect(settingsAfter.packages).toEqual([])

    // Legacy .agentweave-package.json without `mcpServers` preserves fallback reminder across upgrade
    const legacyPkgDir = join(home, '.pi/agent/agentweave-packages/doc-kit')
    await mkdir(legacyPkgDir, { recursive: true })
    await writeFile(
      join(legacyPkgDir, '.agentweave-package.json'),
      JSON.stringify({
        id: 'doc-kit',
        name: 'doc-kit',
        managedBy: 'installer',
      }),
    )
    await writeFile(
      join(home, '.pi/agent/mcp.json'),
      JSON.stringify({ mcpServers: { legacy: { url: 'https://x.test/mcp' } } }),
    )
    await installFromBuildManifest({
      buildDir: join(repo, 'dist-v2'),
      manifest: v2Manifest,
      targets: ['pi'],
      home,
    })
    const legacyInspect = await inspectInstalledPluginTargets({
      pluginName: 'doc-kit',
      targets: ['pi'],
      home,
    })
    expect(legacyInspect[0].warnings).toEqual([])
    const legacyUninstall = await uninstallPlugin({
      pluginName: 'doc-kit',
      targets: ['pi'],
      home,
      dryRun: true,
    })
    expect(legacyUninstall.results[0].warnings).toEqual([
      '如该插件曾拆包写入 ~/.pi/agent/mcp.json，请按需手动检查并移除对应 MCP 项',
    ])
  })
})
