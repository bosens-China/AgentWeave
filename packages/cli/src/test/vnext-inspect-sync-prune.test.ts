import { encodeBase64 as b64, encodeJson } from '@agentweave/core'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from '../cli-runner.js'
import { pluginFromFiles } from '../central/plugin/plugin.js'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

let home: string
let root: string
let service: ReturnType<typeof createService>

async function cli(args: string[]) {
  const out: string[] = []
  await runCli({
    args: ['--root', root, ...args],
    home,
    isTTY: false,
    write: (line) => out.push(line),
  })
  return out.join('\n')
}

async function writeSkill(dir: string, id: string, body: string) {
  const folder = join(dir, id)
  await mkdir(folder, { recursive: true })
  const filePath = join(folder, 'SKILL.md')
  await writeFile(
    filePath,
    `---\nname: ${id}\ndescription: Skill ${id}\n---\n${body}\n`,
  )
  return folder
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-vnext-'))
  root = join(home, 'AgentWeave')
  await installFixtureAgents(home, 'codex', 'claude', 'cursor', 'pi')
  await mkdir(join(home, '.pi/agent'), { recursive: true })
  service = createService({ home, root })
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

describe('AgentWeave vNext: inspect, deterministic sync, and prune', () => {
  it('removes ui and serve commands from CLI', async () => {
    await expect(cli(['ui'])).rejects.toThrow('未知命令')
    await expect(cli(['serve'])).rejects.toThrow('未知命令')
  })

  it('inspect is strictly read-only, filters builtin and Claude account by default, and returns exact paths and statuses', async () => {
    // 1. Codex builtin plugin (with Windows \\?\ prefix on win32)
    const codexRoot = join(home, '.codex')
    const bundledMarket = join(
      codexRoot,
      '.tmp/bundled-marketplaces/openai-bundled',
    )
    await mkdir(join(bundledMarket, '.agents/plugins'), { recursive: true })
    await mkdir(join(bundledMarket, 'plugins/browser/.codex-plugin'), {
      recursive: true,
    })
    await mkdir(
      join(
        codexRoot,
        'plugins/cache/openai-bundled/browser/1/.codex-plugin',
      ),
      { recursive: true },
    )
    await writeFile(
      join(bundledMarket, '.agents/plugins/marketplace.json'),
      JSON.stringify({
        name: 'openai-bundled',
        plugins: [
          {
            name: 'browser',
            source: { source: 'local', path: './plugins/browser' },
          },
        ],
      }),
    )
    const browserManifest = JSON.stringify({ name: 'browser', version: '1.0.0' })
    await writeFile(
      join(bundledMarket, 'plugins/browser/.codex-plugin/plugin.json'),
      browserManifest,
    )
    await writeFile(
      join(
        codexRoot,
        'plugins/cache/openai-bundled/browser/1/.codex-plugin/plugin.json',
      ),
      browserManifest,
    )
    const verbatimSource =
      process.platform === 'win32' ? `\\\\?\\${bundledMarket}` : bundledMarket
    await writeFile(
      join(codexRoot, 'config.toml'),
      `[marketplaces.openai-bundled]\nsource_type = "local"\nsource = ${JSON.stringify(verbatimSource)}\n[plugins."browser@openai-bundled"]\nenabled = true\n`,
    )

    // 2. Claude builtin + account-synced + regular user plugin
    const claudeRoot = join(home, '.claude')
    const claudePlugins: Record<string, Array<{ scope: string; installPath: string }>> = {}
    for (const [nativeId, ver] of [
      ['guard@builtin', '1.0.0'],
      ['cloud-sync@synced', '2.0.0'],
      ['user-kit@community', '1.2.3'],
    ]) {
      const name = nativeId.split('@')[0]
      const installPath = join(claudeRoot, 'plugins/cache', nativeId)
      await mkdir(join(installPath, '.claude-plugin'), { recursive: true })
      await writeFile(
        join(installPath, '.claude-plugin/plugin.json'),
        JSON.stringify({ name, version: ver, description: `${name} desc` }),
      )
      claudePlugins[nativeId] = [{ scope: 'user', installPath }]
    }
    await mkdir(join(claudeRoot, 'plugins'), { recursive: true })
    await writeFile(
      join(claudeRoot, 'plugins/installed_plugins.json'),
      JSON.stringify({ plugins: claudePlugins }),
    )

    // 3. Cursor MCPs (one builtin node_repl, one user MCP) + global instructions with orphaned plugin block
    await mkdir(join(home, '.cursor'), { recursive: true })
    await writeFile(
      join(home, '.cursor/mcp.json'),
      JSON.stringify({
        mcpServers: {
          node_repl: {
            command:
              '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl',
          },
          docs: { url: 'https://docs.example.test/mcp' },
        },
      }),
    )
    await writeFile(
      join(claudeRoot, 'CLAUDE.md'),
      '<!-- agentweave:orphan-kit:start -->\nOld rule\n<!-- agentweave:orphan-kit:end -->\n\nPersonal rule\n',
    )

    // 4. Add one matching skill to central store & disk to verify `same` status
    await service.run('create-resource', {
      kind: 'skill',
      id: 'aligned-skill',
      description: 'Aligned',
      text: 'Same body',
    })
    const syncPreview = await service.run('preview-sync', {
      targetId: 'claude',
      kinds: ['skill'],
    })
    await service.run('apply-sync', {
      targetId: 'claude',
      kinds: ['skill'],
      revision: syncPreview.revision,
    })

    // Verify inspect is read-only (does not create localSnapshot in settings)
    const beforeSettings = await readFile(
      join(root, 'agentweave-settings.json'),
      'utf8',
    ).catch(() => null)
    const inspected = JSON.parse(await cli(['inspect', '--json']))
    const afterSettings = await readFile(
      join(root, 'agentweave-settings.json'),
      'utf8',
    ).catch(() => null)
    expect(afterSettings).toBe(beforeSettings)

    // Default filters out builtin (browser, guard, node_repl) and account (cloud-sync)
    expect(inspected.filtered.builtin).toBeGreaterThanOrEqual(3)
    expect(inspected.filtered.account).toBe(1)
    const itemKeys = inspected.items.map(
      (i: { kind: string; resourceId: string }) => `${i.kind}:${i.resourceId}`,
    )
    expect(itemKeys).not.toContain('plugin:browser')
    expect(itemKeys).not.toContain('plugin:guard')
    expect(itemKeys).not.toContain('plugin:cloud-sync')
    expect(itemKeys).not.toContain('mcp:node_repl')
    expect(itemKeys).toContain('plugin:user-kit')
    expect(itemKeys).toContain('mcp:docs')
    expect(itemKeys).toContain('skill:aligned-skill')
    expect(itemKeys).toContain('instructions:agents')

    const userKit = inspected.items.find(
      (i: { resourceId: string }) => i.resourceId === 'user-kit',
    )
    expect(userKit).toMatchObject({
      kind: 'plugin',
      status: 'new',
      version: '1.2.3',
      readers: ['claude'],
    })
    expect(userKit.physicalPath).toContain('user-kit@community')

    const docsMcp = inspected.items.find(
      (i: { resourceId: string }) => i.resourceId === 'docs',
    )
    expect(docsMcp).toMatchObject({
      kind: 'mcp',
      mcpEndpoint: 'https://docs.example.test/mcp',
      status: 'new',
    })

    const aligned = inspected.items.find(
      (i: { resourceId: string }) => i.resourceId === 'aligned-skill',
    )
    expect(aligned.status).toBe('same')

    // Instructions snapshot includes orphaned plugin block
    const claudeInstr = inspected.instructions.find(
      (f: { targetId: string }) => f.targetId === 'claude',
    )
    expect(claudeInstr.pluginBlocks).toContainEqual(
      expect.objectContaining({
        pluginName: 'orphan-kit',
        status: 'orphaned',
      }),
    )

    // --all reveals builtin and account items with managedBy tags
    const inspectedAll = JSON.parse(await cli(['inspect', '--all', '--json']))
    expect(inspectedAll.items).toContainEqual(
      expect.objectContaining({
        kind: 'plugin',
        resourceId: 'browser',
        managedBy: 'builtin',
        builtin: true,
      }),
    )
    expect(inspectedAll.items).toContainEqual(
      expect.objectContaining({
        kind: 'plugin',
        resourceId: 'cloud-sync',
        managedBy: 'account',
      }),
    )

    // --kind filters cleanly
    const mcpOnly = JSON.parse(
      await cli(['inspect', '--kind', 'mcp', '--json']),
    )
    expect(mcpOnly.items.map((i: { resourceId: string }) => i.resourceId)).toEqual([
      'docs',
    ])
  })

  it('wraps unmanaged global rules in place when non-plugin body matches store/AGENTS.md without duplicating', async () => {
    const claudeMd = join(home, '.claude/CLAUDE.md')
    await mkdir(join(home, '.claude'), { recursive: true })
    await writeFile(
      claudeMd,
      [
        '<!-- agentweave:demo-plugin:start -->',
        'Plugin rule line',
        '<!-- agentweave:demo-plugin:end -->',
        '',
        '<!-- codebase-memory-mcp:start -->',
        'Use codebase-memory-mcp tools',
        '<!-- codebase-memory-mcp:end -->',
        '',
      ].join('\n'),
    )

    await cli([
      'rules',
      'set',
      '--text',
      '<!-- codebase-memory-mcp:start -->\nUse codebase-memory-mcp tools\n<!-- codebase-memory-mcp:end -->',
    ])
    await cli(['rules', 'sync', '--target', 'claude', '--apply', '--yes'])

    const written = await readFile(claudeMd, 'utf8')
    // Must wrap in place (only ONE copy of codebase-memory-mcp, preserving plugin block!)
    expect(written.split('Use codebase-memory-mcp tools').length - 1).toBe(1)
    expect(written).toContain('<!-- agentweave:demo-plugin:start -->')
    expect(written).toContain('Plugin rule line')
    expect(written).toContain('<!-- agentweave:start -->')
    expect(written).toContain('<!-- agentweave:end -->')

    // Re-running sync is a clean no-op
    const planAfter = await service.run('preview-sync', {
      targetId: 'claude',
      kinds: ['instructions'],
    })
    expect(planAfter.changes).toEqual([])
  })

  it('prune cleans extra plugins, MCPs, private & shadowed skills, unified shared pool, orphaned rule blocks, and respects builtins & symlink targets', async () => {
    // Central store has ONLY plugin:keep-kit, skill:keep-skill, mcp:keep-mcp
    const keepPlugin = pluginFromFiles(
      {
        'plugin.json': encodeJson({ name: 'keep-kit' }),
        'skills/bundled-skill/SKILL.md': b64(
          '---\nname: bundled-skill\ndescription: Bundled\n---\nFrom plugin',
        ),
      },
      {},
      'portable',
      true,
    )!
    await service.run('save-resource', { resource: keepPlugin })
    await service.run('create-resource', {
      kind: 'skill',
      id: 'keep-skill',
      description: 'Keep skill',
      text: 'Keep me',
    })
    await service.run('create-resource', {
      kind: 'mcp',
      id: 'keep-mcp',
      transport: 'streamable-http',
      url: 'https://keep.example.test/mcp',
    })

    // Sync central resources to cursor & pi
    await cli([
      'sync',
      '--all',
      '--target',
      'cursor',
      '--target',
      'pi',
      '--apply',
      '--yes',
    ])

    // Plant extra redundant items on disk:
    // 1. Extra Cursor plugin + extra Pi installer plugin
    const extraCursorPlugin = join(home, '.cursor/plugins/local/extra-kit')
    await mkdir(join(extraCursorPlugin, '.cursor-plugin'), { recursive: true })
    await writeFile(
      join(extraCursorPlugin, '.cursor-plugin/plugin.json'),
      JSON.stringify({ name: 'extra-kit' }),
    )
    const extraPiPkg = join(home, '.pi/agent/agentweave-packages/extra-pi')
    await mkdir(join(extraPiPkg, 'skills/extra-pi-skill'), { recursive: true })
    await writeFile(
      join(extraPiPkg, 'package.json'),
      JSON.stringify({ name: 'extra-pi', pi: { skills: ['./skills'] } }),
    )
    await writeFile(
      join(extraPiPkg, 'skills/extra-pi-skill/SKILL.md'),
      '---\nname: extra-pi-skill\ndescription: Extra\n---\nExtra',
    )
    await writeFile(
      join(extraPiPkg, '.agentweave-package.json'),
      JSON.stringify({ id: 'extra-pi', name: 'extra-pi', managedBy: 'installer' }),
    )
    const piSettingsPath = join(home, '.pi/agent/settings.json')
    const piSettings = JSON.parse(await readFile(piSettingsPath, 'utf8'))
    piSettings.packages.push(extraPiPkg)
    await writeFile(piSettingsPath, JSON.stringify(piSettings, null, 2))

    // 2. Extra MCP + builtin node_repl MCP + unparseable MCP on Cursor
    const cursorMcpPath = join(home, '.cursor/mcp.json')
    const cursorMcp = JSON.parse(await readFile(cursorMcpPath, 'utf8'))
    cursorMcp.mcpServers.extra_mcp = { url: 'https://extra.example.test/mcp' }
    cursorMcp.mcpServers.node_repl = {
      command:
        '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl',
    }
    cursorMcp.mcpServers.broken_mcp = { url: 'ftp://invalid.example.test' }
    await writeFile(cursorMcpPath, JSON.stringify(cursorMcp, null, 2))

    // 3. Extra private loose skill + plugin-shadowed loose skill + external symlinked/junctioned skill
    const extraPrivateSkill = await writeSkill(
      join(home, '.cursor/skills'),
      'extra-private',
      'Extra private',
    )
    const shadowedSharedSkill = await writeSkill(
      join(home, '.agents/skills'),
      'bundled-skill',
      'Loose duplicate shadowed by keep-kit',
    )
    const extraSharedSkill = await writeSkill(
      join(home, '.agents/skills'),
      'extra-shared',
      'Extra shared',
    )
    const externalDir = join(home, 'external-skill-source')
    await mkdir(externalDir, { recursive: true })
    await writeFile(
      join(externalDir, 'SKILL.md'),
      '---\nname: linked-skill\ndescription: Linked\n---\nExternal target content\n',
    )
    const linkedSkillPath = join(home, '.claude/skills/linked-skill')
    await mkdir(join(home, '.claude/skills'), { recursive: true })
    await symlink(
      externalDir,
      linkedSkillPath,
      process.platform === 'win32' ? 'junction' : 'dir',
    )

    // 4. Orphaned plugin rule block + third-party block + personal block in CLAUDE.md
    const claudeMd = join(home, '.claude/CLAUDE.md')
    await writeFile(
      claudeMd,
      [
        '<!-- codebase-memory-mcp:start -->',
        'Keep third party',
        '<!-- codebase-memory-mcp:end -->',
        '',
        '<!-- agentweave:start -->',
        'Keep personal',
        '<!-- agentweave:end -->',
        '',
        '<!-- agentweave:old-plugin:start -->',
        'Remove orphaned plugin rule',
        '<!-- agentweave:old-plugin:end -->',
        '',
      ].join('\n'),
    )

    // 5. Claude builtin & account plugins must be strictly protected
    const claudePlugins: Record<string, Array<{ scope: string; installPath: string }>> = {}
    for (const nativeId of ['guard@builtin', 'acct@synced']) {
      const name = nativeId.split('@')[0]
      const dir = join(home, '.claude/plugins/cache', nativeId)
      await mkdir(join(dir, '.claude-plugin'), { recursive: true })
      await writeFile(
        join(dir, '.claude-plugin/plugin.json'),
        JSON.stringify({ name }),
      )
      claudePlugins[nativeId] = [{ scope: 'user', installPath: dir }]
    }
    await mkdir(join(home, '.claude/plugins'), { recursive: true })
    await writeFile(
      join(home, '.claude/plugins/installed_plugins.json'),
      JSON.stringify({ plugins: claudePlugins }),
    )

    // A. Single-target prune (cursor) defaults to conservative on shared pool (~/.agents/skills/)
    const singlePreview = JSON.parse(await cli(['prune', 'cursor', '--json']))
    expect(singlePreview.dryRun).toBe(true)
    expect(singlePreview.unifiedSharedPool).toBe(false)
    expect(singlePreview.items.some((i: { shared?: boolean }) => i.shared)).toBe(
      false,
    )
    expect(singlePreview.skipped).toContainEqual(
      expect.objectContaining({
        kind: 'skill',
        key: 'skill:extra-shared',
        reason: 'shared-in-use',
      }),
    )
    expect(singlePreview.skipped).toContainEqual(
      expect.objectContaining({
        kind: 'mcp',
        key: 'mcp:node_repl',
        reason: 'builtin',
      }),
    )
    expect(singlePreview.skipped).toContainEqual(
      expect.objectContaining({
        kind: 'mcp',
        key: 'mcp:broken_mcp',
        reason: 'unparseable',
      }),
    )
    // Dry-run modified nothing
    expect((await lstat(extraCursorPlugin)).isDirectory()).toBe(true)

    // B. Unified --all prune preview covers all shared-pool consumers & plans full cleanup
    const allPreview = JSON.parse(await cli(['prune', '--all', '--json']))
    expect(allPreview.dryRun).toBe(true)
    expect(allPreview.unifiedSharedPool).toBe(true)
    const plannedKeys = allPreview.items.map((i: { key: string }) => i.key)
    expect(plannedKeys).toEqual(
      expect.arrayContaining([
        'plugin:extra-kit',
        'plugin:extra-pi',
        'mcp:extra_mcp',
        'skill:extra-private',
        'skill:linked-skill',
        'skill:extra-shared',
        'skill:bundled-skill',
        'instructions:agentweave:old-plugin',
      ]),
    )
    expect(plannedKeys).not.toContain('plugin:keep-kit')
    expect(plannedKeys).not.toContain('plugin:guard')
    expect(plannedKeys).not.toContain('plugin:acct')
    expect(plannedKeys).not.toContain('mcp:keep-mcp')
    expect(plannedKeys).not.toContain('mcp:node_repl')
    expect(plannedKeys).not.toContain('skill:keep-skill')

    const shadowedItem = allPreview.items.find(
      (i: { key: string }) => i.key === 'skill:bundled-skill',
    )
    expect(shadowedItem).toMatchObject({
      reason: 'plugin-shadowed-skill',
      shared: true,
    })
    const linkedItem = allPreview.items.find(
      (i: { key: string }) => i.key === 'skill:linked-skill',
    )
    expect(linkedItem.isSymlink).toBe(true)

    // C. Execute unified prune with --apply --yes
    const applied = JSON.parse(
      await cli(['prune', '--all', '--apply', '--yes', '--json']),
    )
    expect(applied.dryRun).toBe(false)
    expect(applied.failed).toEqual([])

    // Extra items deleted
    await expect(lstat(extraCursorPlugin)).rejects.toThrow()
    await expect(lstat(extraPiPkg)).rejects.toThrow()
    await expect(lstat(extraPrivateSkill)).rejects.toThrow()
    await expect(lstat(extraSharedSkill)).rejects.toThrow()
    await expect(lstat(shadowedSharedSkill)).rejects.toThrow()
    await expect(lstat(linkedSkillPath)).rejects.toThrow()

    // External symlink target MUST remain completely intact!
    expect(await readFile(join(externalDir, 'SKILL.md'), 'utf8')).toContain(
      'External target content',
    )

    // Central store items & protected builtins/unparseable MCPs MUST remain intact!
    expect(
      (await lstat(join(home, '.cursor/plugins/local/keep-kit'))).isDirectory(),
    ).toBe(true)
    expect(
      (await lstat(join(home, '.agents/skills/keep-skill'))).isDirectory(),
    ).toBe(true)
    const piSettingsAfter = JSON.parse(await readFile(piSettingsPath, 'utf8'))
    expect(piSettingsAfter.packages).toHaveLength(1)
    const cursorMcpAfter = JSON.parse(await readFile(cursorMcpPath, 'utf8'))
    expect(cursorMcpAfter.mcpServers.keep_mcp ?? cursorMcpAfter.mcpServers['keep-mcp']).toBeDefined()
    expect(cursorMcpAfter.mcpServers.node_repl).toBeDefined()
    expect(cursorMcpAfter.mcpServers.broken_mcp).toBeDefined()
    expect(cursorMcpAfter.mcpServers.extra_mcp).toBeUndefined()

    // CLAUDE.md kept third-party block and personal block, removed only orphaned plugin block
    const claudeMdAfter = await readFile(claudeMd, 'utf8')
    expect(claudeMdAfter).toContain('Keep third party')
    expect(claudeMdAfter).toContain('Keep personal')
    expect(claudeMdAfter).not.toContain('old-plugin')

    // D. Follow-up prune --all is now empty
    const steady = JSON.parse(await cli(['prune', '--all', '--json']))
    expect(steady.items).toEqual([])
  })

  it('suppresses warnings belonging to filtered builtin issues in inspect unless --all is passed', async () => {
    const codexRoot = join(home, '.codex')
    const runtimeMarket = join(
      home,
      '.cache/codex-runtimes/codex-primary-runtime/plugins/openai-primary-runtime',
    )
    await mkdir(join(runtimeMarket, '.agents/plugins'), { recursive: true })
    await mkdir(
      join(runtimeMarket, 'plugins/presentations/.codex-plugin'),
      { recursive: true },
    )
    const cacheDir = join(
      codexRoot,
      'plugins/cache/openai-primary-runtime/presentations/1',
    )
    await mkdir(join(cacheDir, '.codex-plugin'), { recursive: true })
    await mkdir(join(cacheDir, 'skills/BadCase'), { recursive: true })
    await writeFile(
      join(runtimeMarket, '.agents/plugins/marketplace.json'),
      JSON.stringify({
        name: 'openai-primary-runtime',
        plugins: [
          {
            name: 'presentations',
            source: { source: 'local', path: './plugins/presentations' },
          },
        ],
      }),
    )
    const manifest = JSON.stringify({
      name: 'presentations',
      version: '1.0.0',
      skills: './skills/',
    })
    await writeFile(
      join(runtimeMarket, 'plugins/presentations/.codex-plugin/plugin.json'),
      manifest,
    )
    await writeFile(join(cacheDir, '.codex-plugin/plugin.json'), manifest)
    await writeFile(
      join(cacheDir, 'skills/BadCase/SKILL.md'),
      '---\nname: BadCase\ndescription: Uppercase builtin skill\n---\nBody\n',
    )
    await writeFile(
      join(codexRoot, 'config.toml'),
      `[marketplaces.openai-primary-runtime]\nsource_type = "local"\nsource = ${JSON.stringify(runtimeMarket)}\n[plugins."presentations@openai-primary-runtime"]\nenabled = true\n`,
    )

    const defaultInspect = JSON.parse(await cli(['inspect', 'codex', '--json']))
    expect(defaultInspect.issues).toEqual([])
    expect(defaultInspect.warnings).toEqual([])
    expect(defaultInspect.filtered.builtin).toBeGreaterThanOrEqual(1)

    const allInspect = JSON.parse(
      await cli(['inspect', 'codex', '--all', '--json']),
    )
    expect(allInspect.issues.length).toBeGreaterThanOrEqual(1)
    expect(allInspect.warnings.length).toBeGreaterThanOrEqual(1)
  })

  it.skipIf(process.platform === 'win32')(
    'refuses to modify a leaf-symlinked global instruction file during prune',
    async () => {
      const outside = join(home, 'outside-claude.md')
      await writeFile(
        outside,
        '<!-- agentweave:old-plugin:start -->\nOrphan\n<!-- agentweave:old-plugin:end -->\nKeep\n',
      )
      await mkdir(join(home, '.claude'), { recursive: true })
      const claudeLink = join(home, '.claude/CLAUDE.md')
      await symlink(outside, claudeLink)

      const preview = await service.run('preview-prune', {
        targetIds: ['claude'],
        kinds: ['instructions'],
      })
      expect(preview.items).toHaveLength(1)
      const applied = await service.run('apply-prune', {
        targetIds: ['claude'],
        kinds: ['instructions'],
        revision: preview.revision,
      })
      expect(applied.removed).toEqual([])
      expect(applied.failed).toHaveLength(1)
      expect(applied.failed[0].error).toContain('符号链接')
      expect(await readFile(outside, 'utf8')).toContain('Orphan')
    },
  )

  it('prunes both a Codex native plugin and a Codex MCP sharing config.toml in a single apply-prune pass', async () => {
    const codexRoot = join(home, '.codex')
    const rogueCache = join(
      codexRoot,
      'plugins/cache/third-party/rogue-plugin/1.0.0',
    )
    await mkdir(join(rogueCache, '.codex-plugin'), { recursive: true })
    await writeFile(
      join(rogueCache, '.codex-plugin/plugin.json'),
      JSON.stringify({ name: 'rogue-plugin', version: '1.0.0' }),
    )
    const configPath = join(codexRoot, 'config.toml')
    await writeFile(
      configPath,
      [
        '[plugins."rogue-plugin@third-party"]',
        'enabled = true',
        '',
        '[mcp_servers.extra-mcp]',
        'url = "https://extra.example.test/mcp"',
        '',
        '[mcp_servers.kept-mcp]',
        'url = "https://kept.example.test/mcp"',
        '',
      ].join('\n'),
    )
    await service.run('create-resource', {
      kind: 'mcp',
      id: 'kept-mcp',
      transport: 'streamable-http',
      url: 'https://kept.example.test/mcp',
    })

    // Replace fake codex binary with a shim that actually removes [plugins."..."] from config.toml
    const shimScript = join(home, '.local/bin/codex-shim.mjs')
    await writeFile(
      shimScript,
      `import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
if (args[0] === 'plugin' && args[1] === 'remove') {
  const cfgPath = join(process.env.CODEX_HOME, 'config.toml')
  const raw = readFileSync(cfgPath, 'utf8')
  const next = raw.replace(/\\[plugins\\."rogue-plugin@third-party"\\]\\r?\\nenabled = true\\r?\\n?/, '')
  writeFileSync(cfgPath, next, 'utf8')
}
process.stdout.write('{}\\n')
`,
    )
    if (process.platform === 'win32') {
      await writeFile(
        join(home, '.local/bin/codex.cmd'),
        `@echo off\r\n"${process.execPath}" "${shimScript}" %*\r\n`,
      )
    } else {
      const bin = join(home, '.local/bin/codex')
      await writeFile(bin, `#!/bin/sh\nexec "${process.execPath}" "${shimScript}" "$@"\n`)
    }

    const preview = JSON.parse(await cli(['prune', 'codex', '--json']))
    expect(preview.items.map((i: { key: string }) => i.key).sort()).toEqual([
      'mcp:extra-mcp',
      'plugin:rogue-plugin',
    ])

    const applied = JSON.parse(
      await cli(['prune', 'codex', '--apply', '--yes', '--json']),
    )
    expect(applied.failed).toEqual([])
    expect(applied.removed.map((i: { key: string }) => i.key).sort()).toEqual([
      'mcp:extra-mcp',
      'plugin:rogue-plugin',
    ])

    const afterToml = await readFile(configPath, 'utf8')
    expect(afterToml).not.toContain('rogue-plugin')
    expect(afterToml).not.toContain('extra-mcp')
    expect(afterToml).toContain('kept-mcp')
  })
})
