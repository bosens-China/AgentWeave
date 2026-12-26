import {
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
import { encodeBase64 as b64, encodeJson } from '@agentweave/core'
import {
  codexAgentManagedHeader,
  isCodexAgentManagedByPlugin,
} from '@agentweave/protocol/node'
import { splitCodexAgentFiles } from '../adapters/plugin/codex-agents.js'
import { pluginFromFiles } from '../central/plugin/plugin.js'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

let home: string
let service: ReturnType<typeof createService>
let cliLogPath: string

async function installMockCodexCli(homeDir: string) {
  const binDir = join(homeDir, '.local/bin')
  await mkdir(binDir, { recursive: true })
  const scriptPath = join(binDir, 'codex-mock.mjs')
  cliLogPath = join(homeDir, 'codex-cli-log.json')
  await writeFile(
    scriptPath,
    `import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const codexHome = process.env.CODEX_HOME || join(process.env.HOME, '.codex')
const logFile = ${JSON.stringify(cliLogPath)}
const logs = existsSync(logFile) ? JSON.parse(readFileSync(logFile, 'utf8')) : []

function walk(dir, prefix = '') {
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? prefix + '/' + entry.name : entry.name
    if (entry.isDirectory()) out.push(...walk(join(dir, entry.name), rel))
    else out.push(rel)
  }
  return out
}

const configPath = join(codexHome, 'config.toml')
const statePath = join(codexHome, '.mock-state.json')
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { markets: {}, plugins: {} }

function flushConfig() {
  mkdirSync(codexHome, { recursive: true })
  const lines = []
  for (const id of Object.keys(state.plugins)) {
    lines.push('[plugins."' + id + '"]')
    lines.push('enabled = true')
  }
  writeFileSync(configPath, lines.join('\\n') + (lines.length ? '\\n' : ''))
  writeFileSync(statePath, JSON.stringify(state, null, 2))
}

if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'add') {
  const dir = args[3]
  const market = JSON.parse(readFileSync(join(dir, '.agents/plugins/marketplace.json'), 'utf8'))
  state.markets[market.name] = dir
  logs.push({ cmd: 'marketplace add', market: market.name, files: walk(dir) })
  writeFileSync(logFile, JSON.stringify(logs, null, 2))
  flushConfig()
} else if (args[0] === 'plugin' && args[1] === 'add') {
  const nativeId = args[2]
  const [id, market] = nativeId.split('@')
  const marketDir = state.markets[market]
  const cacheDir = join(codexHome, 'plugins/cache', market, id, '1')
  mkdirSync(cacheDir, { recursive: true })
  cpSync(join(marketDir, 'plugins', id), cacheDir, { recursive: true })
  state.plugins[nativeId] = cacheDir
  logs.push({ cmd: 'add', nativeId })
  writeFileSync(logFile, JSON.stringify(logs, null, 2))
  flushConfig()
} else if (args[0] === 'plugin' && args[1] === 'remove') {
  const nativeId = args[2]
  const cacheDir = state.plugins[nativeId]
  if (cacheDir) rmSync(cacheDir, { recursive: true, force: true })
  delete state.plugins[nativeId]
  logs.push({ cmd: 'remove', nativeId })
  writeFileSync(logFile, JSON.stringify(logs, null, 2))
  flushConfig()
} else if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'remove') {
  delete state.markets[args[3]]
  flushConfig()
}
`,
    'utf8',
  )
  if (process.platform === 'win32') {
    await writeFile(
      join(binDir, 'codex.cmd'),
      `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`,
      { mode: 0o755 },
    )
  } else {
    await writeFile(
      join(binDir, 'codex'),
      `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
      { mode: 0o755 },
    )
  }
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-codex-agents-'))
  await installMockCodexCli(home)
  service = createService({ home, root: join(home, 'AgentWeave') })
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

function codexPluginWithAgents(name: string, agents: Record<string, string>) {
  const files: Record<string, string> = {
    '.codex-plugin/plugin.json': encodeJson({ name, version: '1.0.0' }),
    'skills/helper/SKILL.md': b64(
      '---\nname: helper\ndescription: Helper\n---\nHelp.',
    ),
    ...Object.fromEntries(
      Object.entries(agents).map(([fileName, content]) => [
        `codex-agents/${fileName}`,
        b64(content),
      ]),
    ),
  }
  return pluginFromFiles(files, {}, 'codex', true)!
}

describe('Codex .toml subagents managed sync', () => {
  it('splits codex-agents/*.toml out of plugin payload cleanly', () => {
    const split = splitCodexAgentFiles({
      files: {
        '.codex-plugin/plugin.json': b64('{"name":"demo"}'),
        'codex-agents/reviewer.toml': b64('name = "reviewer"\n'),
        'codex-agents/ignore.txt': b64('nope'),
      },
      modes: { 'codex-agents/reviewer.toml': 0o644 },
    })
    expect(Object.keys(split.pluginPayload.files)).toEqual([
      '.codex-plugin/plugin.json',
    ])
    expect(split.agentFiles).toEqual({
      'reviewer.toml': 'name = "reviewer"\n',
    })
  })

  it('skips codex-agents/ in native CLI package, writes managed .toml files, protects user files, and cleans stale files', async () => {
    const agentsDir = join(home, '.codex/agents')
    await mkdir(agentsDir, { recursive: true })
    // User-authored sibling file and colliding user-authored file
    const userCustomPath = join(agentsDir, 'my-custom.toml')
    const userCollisionPath = join(agentsDir, 'collision.toml')
    await writeFile(userCustomPath, 'name = "my-custom"\n')
    await writeFile(userCollisionPath, 'name = "user-collision"\n')

    // Symlink target protection
    const externalToml = join(home, 'ext.toml')
    await writeFile(externalToml, 'name = "external"\n')
    const symlinkPath = join(agentsDir, 'linked.toml')
    await symlink(externalToml, symlinkPath)

    const plugin = codexPluginWithAgents('alpha', {
      'reviewer.toml': `${codexAgentManagedHeader('alpha')}\nname = "reviewer"\ndescription = "v1"\n`,
      'auditor.toml': 'name = "auditor"\ndescription = "auto-header"\n',
      'collision.toml': `${codexAgentManagedHeader('alpha')}\nname = "collision"\n`,
      'linked.toml': `${codexAgentManagedHeader('alpha')}\nname = "linked"\n`,
    })
    await service.run('save-resource', { resource: plugin })

    const plan1 = await service.run('preview-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
    })
    expect(plan1.warnings.join('\n')).toContain('用户自建文件冲突')
    expect(plan1.warnings.join('\n')).toContain('不是普通文件')

    await service.run('apply-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
      revision: plan1.revision,
    })

    // 1. Native CLI marketplace package MUST NOT contain codex-agents/
    const logs = JSON.parse(await readFile(cliLogPath, 'utf8')) as Array<{
      cmd: string
      files?: string[]
    }>
    const marketAdd = logs.find((item) => item.cmd === 'marketplace add')
    expect(marketAdd).toBeDefined()
    expect(
      marketAdd!.files!.some((file) => file.includes('codex-agents/')),
    ).toBe(false)

    // 2. Managed .toml files written to $CODEX_HOME/agents/
    const reviewerRaw = await readFile(join(agentsDir, 'reviewer.toml'), 'utf8')
    const auditorRaw = await readFile(join(agentsDir, 'auditor.toml'), 'utf8')
    expect(isCodexAgentManagedByPlugin(reviewerRaw, 'alpha')).toBe(true)
    expect(reviewerRaw).toContain('description = "v1"')
    expect(isCodexAgentManagedByPlugin(auditorRaw, 'alpha')).toBe(true)

    // 3. User-authored files & symlinks untouched
    expect(await readFile(userCustomPath, 'utf8')).toBe('name = "my-custom"\n')
    expect(await readFile(userCollisionPath, 'utf8')).toBe(
      'name = "user-collision"\n',
    )
    expect(await readFile(externalToml, 'utf8')).toBe('name = "external"\n')

    // 4. Re-sync is idempotent (no redundant plugin reinstall or .toml rewrite)
    const idempotent = await service.run('preview-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
    })
    expect(idempotent.changes).toEqual([])

    // 5. Update plugin: modify reviewer.toml and drop auditor.toml
    const overview = await service.run('overview', { checkDrift: false })
    const updatedPlugin = codexPluginWithAgents('alpha', {
      'reviewer.toml': `${codexAgentManagedHeader('alpha')}\nname = "reviewer"\ndescription = "v2"\n`,
    })
    await service.run('save-resource', {
      resource: updatedPlugin,
      replace: true,
      revision: overview.resourceRevisions['plugin:alpha'],
    })
    const plan2 = await service.run('preview-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
    })
    expect(plan2.deliveries?.[0]?.status).toBe('outdated')
    expect(plan2.changes).toContainEqual(
      expect.objectContaining({
        action: 'overwrite',
        path: join(agentsDir, 'reviewer.toml'),
      }),
    )
    expect(plan2.changes).toContainEqual(
      expect.objectContaining({
        action: 'delete',
        path: join(agentsDir, 'auditor.toml'),
      }),
    )
    await service.run('apply-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
      revision: plan2.revision,
    })
    expect(await readFile(join(agentsDir, 'reviewer.toml'), 'utf8')).toContain(
      'description = "v2"',
    )
    await expect(
      readFile(join(agentsDir, 'auditor.toml')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(userCustomPath, 'utf8')).toBe('name = "my-custom"\n')

    // 5b. If managed .toml is removed locally while main package stays intact, delivery reports outdated
    await rm(join(agentsDir, 'reviewer.toml'), { force: true })
    const missingAgentPlan = await service.run('preview-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
    })
    expect(missingAgentPlan.deliveries?.[0]?.status).toBe('outdated')
    await service.run('apply-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
      revision: missingAgentPlan.revision,
    })
    expect(await readFile(join(agentsDir, 'reviewer.toml'), 'utf8')).toContain(
      'description = "v2"',
    )

    // 6. Remove plugin from store: sync never implicitly deletes it; explicit prune removes remaining managed .toml and preserves user custom .toml
    await service.run('delete-resource', { key: 'plugin:alpha' })
    const syncAfterDelete = await service.run('preview-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
    })
    expect(syncAfterDelete.changes).toEqual([])
    expect(syncAfterDelete.untracked).toContainEqual(
      expect.objectContaining({ key: 'plugin:alpha', reason: 'not-in-store' }),
    )
    expect(await readFile(join(agentsDir, 'reviewer.toml'), 'utf8')).toContain(
      'description = "v2"',
    )

    const prunePlan = await service.run('preview-prune', {
      targetIds: ['codex'],
      kinds: ['plugin'],
    })
    expect(prunePlan.items).toContainEqual(
      expect.objectContaining({ key: 'plugin:alpha' }),
    )
    await service.run('apply-prune', {
      targetIds: ['codex'],
      kinds: ['plugin'],
      revision: prunePlan.revision,
    })
    await expect(
      readFile(join(agentsDir, 'reviewer.toml')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(userCustomPath, 'utf8')).toBe('name = "my-custom"\n')
  })

  it('updates managed agents from portable Markdown even with an Agent Plugins schema', async () => {
    const plugin = pluginFromFiles(
      {
        'plugin.json': encodeJson({
          name: 'schema-kit',
          $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
        }),
        'agents/review.md': b64(
          '---\nname: review\ndescription: Review\n---\nInspect changes.',
        ),
      },
      {},
      'portable',
      true,
    )!
    await service.run('save-resource', { resource: plugin })
    const dir = join(home, '.codex/agents')
    const path = join(dir, 'review.toml')
    await mkdir(dir, { recursive: true })
    await writeFile(
      path,
      codexAgentManagedHeader('schema-kit') + '\nname = "old"\n',
    )
    const scope = { targetId: 'codex', kinds: ['plugin'] as ['plugin'] }
    const plan = await service.run('preview-sync', scope)
    expect(plan.changes).toContainEqual(
      expect.objectContaining({ path, action: 'overwrite' }),
    )
    await service.run('apply-sync', { ...scope, revision: plan.revision })
    expect(await readFile(path, 'utf8')).toContain(
      'developer_instructions = "Inspect changes."',
    )
    expect((await service.run('preview-sync', scope)).changes).toEqual([])
  })

  it('compiles portable agents/*.md end-to-end into managed Codex $CODEX_HOME/agents/*.toml and cleans up on removal', async () => {
    const portable = pluginFromFiles(
      {
        'plugin.json': encodeJson({
          name: 'beta',
          version: '1.0.0',
          description: 'Portable plugin with standard agents',
        }),
        'skills/inspect/SKILL.md': b64(
          '---\nname: inspect\ndescription: Inspect\n---\nInspect repo.\n',
        ),
        'agents/security-reviewer.md': b64(
          [
            '---',
            'name: security-reviewer',
            'description: Audits diffs for security regressions.',
            'model: gpt-5.4',
            'effort: high',
            'readonly: true',
            '---',
            '',
            'Inspect code carefully without modifying files.',
          ].join('\n'),
        ),
      },
      {},
      'portable',
      true,
    )!
    await service.run('save-resource', { resource: portable })

    const plan = await service.run('preview-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
    })
    await service.run('apply-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
      revision: plan.revision,
    })

    const tomlPath = join(home, '.codex/agents/security-reviewer.toml')
    const tomlRaw = await readFile(tomlPath, 'utf8')
    expect(isCodexAgentManagedByPlugin(tomlRaw, 'beta')).toBe(true)
    expect(tomlRaw).toContain('name = "security-reviewer"')
    expect(tomlRaw).toContain(
      'description = "Audits diffs for security regressions."',
    )
    expect(tomlRaw).toContain('developer_instructions =')
    expect(tomlRaw).toContain('model = "gpt-5.4"')
    expect(tomlRaw).toContain('model_reasoning_effort = "high"')
    expect(tomlRaw).toContain('[features]')
    expect(tomlRaw).toContain('shell_tool = false')

    // Native CLI package has no codex-agents/ and no stray agents/*.md
    const logs = JSON.parse(await readFile(cliLogPath, 'utf8')) as Array<{
      cmd: string
      files?: string[]
    }>
    const marketAdd = logs.find((item) => item.cmd === 'marketplace add')
    expect(
      marketAdd?.files?.some(
        (file) => file.includes('codex-agents/') || file.includes('/agents/'),
      ),
    ).toBe(false)

    // Deleting from central repo does not implicitly delete on sync; explicit prune removes plugin and managed .toml
    await service.run('delete-resource', { key: 'plugin:beta' })
    const syncAfterDelete = await service.run('preview-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
    })
    expect(syncAfterDelete.changes).toEqual([])
    expect(syncAfterDelete.untracked).toContainEqual(
      expect.objectContaining({ kind: 'plugin', key: 'plugin:beta' }),
    )
    const prunePlan = await service.run('preview-prune', {
      targetIds: ['codex'],
      kinds: ['plugin'],
    })
    expect(prunePlan.items).toContainEqual(
      expect.objectContaining({ kind: 'plugin', key: 'plugin:beta' }),
    )
    await service.run('apply-prune', {
      targetIds: ['codex'],
      kinds: ['plugin'],
      revision: prunePlan.revision,
    })
    await expect(readFile(tomlPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('recovers managed $CODEX_HOME/agents/*.toml during reverse import, canonicalizes Codex 1.0.0 plugin, and syncs back without false drift or deletion', async () => {
    await installFixtureAgents(home, 'cursor', 'claude')

    // Pre-install a Codex 1.0.0 plugin in Codex cache + managed subagent + user-owned sibling .toml
    const cacheDir = join(home, '.codex/plugins/cache/local-market/gamma/1.0.0')
    const agentsDir = join(home, '.codex/agents')
    await mkdir(join(cacheDir, 'skills/inspect'), { recursive: true })
    await mkdir(join(cacheDir, 'hooks'), { recursive: true })
    await mkdir(join(cacheDir, 'scripts'), { recursive: true })
    await mkdir(agentsDir, { recursive: true })

    await writeFile(
      join(home, '.codex/config.toml'),
      '[plugins."gamma@local-market"]\nenabled = true\n',
    )
    await writeFile(
      join(cacheDir, 'plugin.json'),
      JSON.stringify(
        {
          $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
          name: 'gamma',
          version: '1.0.0',
          description: 'Gamma Codex 1.0.0 plugin',
          extensions: {
            'com.openai': {
              hooks: './hooks/hooks.json',
            },
          },
        },
        null,
        2,
      ) + '\n',
    )
    await writeFile(
      join(cacheDir, 'skills/inspect/SKILL.md'),
      '---\nname: inspect\ndescription: Inspect\n---\nInspect repo.\n',
    )
    await writeFile(
      join(cacheDir, 'mcp.json'),
      JSON.stringify(
        {
          $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
          mcpServers: {
            helper: {
              type: 'stdio',
              command: 'node',
              args: ['${PLUGIN_ROOT}/scripts/mcp.cjs'],
            },
          },
        },
        null,
        2,
      ) + '\n',
    )
    await writeFile(
      join(cacheDir, 'scripts/mcp.cjs'),
      'console.log("gamma-mcp")\n',
    )
    await writeFile(
      join(cacheDir, 'hooks/hooks.json'),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                matcher: 'Bash',
                hooks: [
                  {
                    type: 'command',
                    command: '${PLUGIN_ROOT}/scripts/guard.sh',
                  },
                ],
              },
            ],
          },
        },
        null,
        2,
      ) + '\n',
    )
    await writeFile(
      join(cacheDir, 'scripts/guard.sh'),
      '#!/bin/sh\necho "{}"\n',
      { mode: 0o755 },
    )

    const managedTomlPath = join(agentsDir, 'security-reviewer.toml')
    const managedToml =
      [
        codexAgentManagedHeader('gamma'),
        'name = "security-reviewer"',
        'description = "Audits diffs for security regressions."',
        'model = "gpt-5.4"',
        'model_reasoning_effort = "high"',
        'developer_instructions = "Inspect code carefully without modifying files."',
        '',
        '[features]',
        'shell_tool = false',
      ].join('\n') + '\n'
    await writeFile(managedTomlPath, managedToml)

    const userTomlPath = join(agentsDir, 'my-own.toml')
    await writeFile(userTomlPath, 'name = "my-own"\n')

    // 1. Scan Codex -> recovers managed subagent into codex-agents/ and ignores user file
    const scan1 = await service.run('scan', { targetIds: ['codex'] })
    const candidate = scan1.candidates.find(
      (c) => c.resource.kind === 'plugin' && c.resource.id === 'gamma',
    )
    expect(candidate).toBeDefined()
    expect(candidate!.resource.filePaths).toContain(
      'codex-agents/security-reviewer.toml',
    )
    expect(candidate!.resource.filePaths).not.toContain(
      'codex-agents/my-own.toml',
    )

    // 2. Import into central store -> canonicalized to clean portable format with agents/*.md & hooks.json
    await service.run('import', { selections: [{ id: candidate!.id }] })
    const overview = await service.run('overview', { checkDrift: false })
    const stored = overview.resources.find((r) => r.id === 'gamma')!
    expect(stored.format).toBe('portable')
    expect(stored.sourceFormat).toBe('codex')
    expect(stored.filePaths ?? Object.keys(stored.files ?? {})).toContain(
      'agents/security-reviewer.md',
    )
    expect(stored.filePaths ?? Object.keys(stored.files ?? {})).toContain(
      'hooks.json',
    )
    expect(stored.filePaths ?? Object.keys(stored.files ?? {})).not.toContain(
      'codex-agents/security-reviewer.toml',
    )
    expect(stored.filePaths ?? Object.keys(stored.files ?? {})).not.toContain(
      'hooks/hooks.json',
    )

    // 3. Re-scan Codex -> status === 'same' (zero false conflict!)
    const scan2 = await service.run('scan', { targetIds: ['codex'] })
    const rescanned = scan2.candidates.find(
      (c) => c.resource.kind === 'plugin' && c.resource.id === 'gamma',
    )
    expect(rescanned?.status).toBe('same')

    // 4. Preview sync back to Codex -> clean no-op, does NOT plan drift or delete managed .toml!
    const codexPlan = await service.run('preview-sync', {
      targetId: 'codex',
      kinds: ['plugin'],
    })
    expect(codexPlan.changes).toEqual([])
    expect(codexPlan.choices ?? []).toEqual([])
    expect(await readFile(managedTomlPath, 'utf8')).toBe(managedToml)
    expect(await readFile(userTomlPath, 'utf8')).toBe('name = "my-own"\n')

    // 5. Cross-platform sync to Cursor delivers recovered subagent, hooks, and clean ${CURSOR_PLUGIN_ROOT} MCP
    const cursorPlan = await service.run('preview-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
    })
    await service.run('apply-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
      revision: cursorPlan.revision,
    })
    const cursorRoot = join(home, '.cursor/plugins/local/gamma')
    const cursorAgent = await readFile(
      join(cursorRoot, 'agents/security-reviewer.md'),
      'utf8',
    )
    expect(cursorAgent).toContain('name: security-reviewer')
    expect(cursorAgent).toContain('readonly: true')
    const cursorMcp = JSON.parse(
      await readFile(join(cursorRoot, 'mcp.json'), 'utf8'),
    )
    expect(cursorMcp.mcpServers.helper).toEqual({
      command: 'node',
      args: ['${CURSOR_PLUGIN_ROOT}/scripts/mcp.cjs'],
    })
    await expect(
      readFile(join(cursorRoot, '.agentweave-runtime/.agentweave-launch.cjs')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
