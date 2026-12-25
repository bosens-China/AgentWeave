import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  antigravityAdapter,
  claudeAdapter,
  codexAdapter,
  cursorAdapter,
  piAdapter,
} from '@agentweave/adapters'
import { codexAgentManagedHeader } from '@agentweave/protocol/node'
import {
  BUILTIN_COMPILE_SPECS,
  compileAgentForTarget,
  compileAgentToCodexToml,
  compilePlugin,
  decodeBase64,
  encodeBase64,
  encodeJson,
  encodeStandardMcpForVariant,
  extractPluginSource,
  isPluginPathVariable,
  normalizeAgentToCanonical,
  normalizeStandardMcpServer,
  parseCodexAgentToml,
  readPluginSource,
  resolveTargetInstallPlan,
  serializePluginSource,
  type CoreTree,
} from '../index.js'
import { makeTempDir } from './core-fixture.js'

const origPiDir = process.env.PI_CODING_AGENT_DIR
const origCodexHome = process.env.CODEX_HOME

afterEach(() => {
  if (origPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR
  else process.env.PI_CODING_AGENT_DIR = origPiDir
  if (origCodexHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = origCodexHome
})

describe('Multi-platform 2026 protocol alignment (Lane A)', () => {
  describe('Pi adapter & MCP variant', () => {
    it('configures mcp.variant=pi, dual AGENTS instructions, and PI_CODING_AGENT_DIR resolution', async () => {
      expect(piAdapter.paths.mcp?.variant).toBe('pi')
      expect(piAdapter.paths.instructions).toEqual([
        '~/.pi/agent/AGENTS.override.md',
        '~/.pi/agent/AGENTS.md',
      ])

      const customRoot = await makeTempDir('pi-env-')
      process.env.PI_CODING_AGENT_DIR = customRoot
      const resolvedCurrentUser = await piAdapter.resolvePaths!(homedir())
      expect(resolvedCurrentUser.root).toBe(customRoot)
      expect(resolvedCurrentUser.mcp).toMatchObject({
        path: join(customRoot, 'mcp.json'),
        variant: 'pi',
      })
      expect(resolvedCurrentUser.instructions).toEqual([
        join(customRoot, 'AGENTS.override.md'),
        join(customRoot, 'AGENTS.md'),
      ])

      // Isolated sandbox home ignores host PI_CODING_AGENT_DIR
      const sandboxHome = await makeTempDir('pi-sandbox-')
      const resolvedSandbox = await piAdapter.resolvePaths!(sandboxHome)
      expect(resolvedSandbox.root).toBe(join(sandboxHome, '.pi/agent'))
      expect(resolvedSandbox.instructions).toEqual([
        join(sandboxHome, '.pi/agent/AGENTS.override.md'),
        join(sandboxHome, '.pi/agent/AGENTS.md'),
      ])
    })

    it('encodes enabled:false and rejects SSE for pi MCP variant', () => {
      expect(
        encodeStandardMcpForVariant(
          'local',
          { command: 'node', args: ['srv.js'], enabled: false },
          'pi',
        ),
      ).toEqual({
        type: 'stdio',
        command: 'node',
        args: ['srv.js'],
        enabled: false,
      })

      expect(
        encodeStandardMcpForVariant(
          'remote',
          { url: 'https://example.com/mcp', enabled: false },
          'pi',
        ),
      ).toEqual({
        type: 'http',
        url: 'https://example.com/mcp',
        enabled: false,
      })

      expect(() =>
        encodeStandardMcpForVariant(
          'legacy-sse',
          { url: 'https://example.com/sse', type: 'sse' },
          'pi',
        ),
      ).toThrow(/Pi 不支持 SSE/u)

      const sampleStdio = {
        command: 'memory-mcp',
        envVars: ['OPTIONAL_CACHE_DIR'],
        env: {
          FIXED: 'yes',
          SAME_NAME: '${SAME_NAME}',
          RENAMED: '${SOURCE_VAR}',
        },
      }
      expect(
        encodeStandardMcpForVariant('memory_1', sampleStdio, 'pi'),
      ).toEqual({
        type: 'stdio',
        command: 'memory-mcp',
        env: { FIXED: 'yes', RENAMED: '${SOURCE_VAR}' },
      })
      expect(
        encodeStandardMcpForVariant('memory_1', sampleStdio, 'cursor'),
      ).toEqual({
        command: 'memory-mcp',
        env: {
          FIXED: 'yes',
          SAME_NAME: '${env:SAME_NAME}',
          RENAMED: '${env:SOURCE_VAR}',
        },
      })
      expect(
        encodeStandardMcpForVariant('memory_1', sampleStdio, 'antigravity'),
      ).toEqual({
        command: 'memory-mcp',
        env: {
          FIXED: 'yes',
          SAME_NAME: '${SAME_NAME}',
          RENAMED: '${SOURCE_VAR}',
        },
      })
      expect(
        encodeStandardMcpForVariant('memory_1', sampleStdio, 'claude'),
      ).toEqual({
        command: 'memory-mcp',
        env: {
          FIXED: 'yes',
          SAME_NAME: '${SAME_NAME}',
          RENAMED: '${SOURCE_VAR}',
        },
      })
      expect(
        encodeStandardMcpForVariant('memory_1', sampleStdio, 'opencode'),
      ).toEqual({
        type: 'local',
        command: ['memory-mcp'],
        environment: {
          FIXED: 'yes',
          SAME_NAME: '{env:SAME_NAME}',
          RENAMED: '{env:SOURCE_VAR}',
        },
      })

      expect(() =>
        encodeStandardMcpForVariant(
          'Astro docs',
          { command: 'npx', args: ['-y', 'astro-docs'] },
          'pi',
        ),
      ).toThrow(/不符合 Pi 规范/u)
    })

    it('emits overridePaths in install plan and cleans both AGENTS files on uninstall', async () => {
      const source = readPluginSource({
        files: {
          'plugin.json': encodeJson({ name: 'pi-kit', version: '1.0.0' }),
          'skills/s/SKILL.md': encodeBase64('---\nname: s\n---\nHello\n'),
          'rules/r.md': encodeBase64('Follow Pi rules.\n'),
        },
      })
      const plan = await resolveTargetInstallPlan('pi', source, undefined, [])
      expect(
        plan.steps.find((s) => s.type === 'upsert-instruction-block'),
      ).toMatchObject({
        path: '{{piRoot}}/AGENTS.md',
        overridePaths: ['{{piRoot}}/AGENTS.override.md'],
      })

      const home = await makeTempDir('pi-uninstall-')
      const piRoot = join(home, '.pi/agent')
      await mkdir(piRoot, { recursive: true })
      const block =
        '<!-- agentweave:pi-kit:start -->\nRule\n<!-- agentweave:pi-kit:end -->\n'
      await writeFile(join(piRoot, 'AGENTS.override.md'), `Top\n\n${block}`)
      await writeFile(join(piRoot, 'AGENTS.md'), `Base\n\n${block}`)

      const res = await piAdapter.installer!.uninstall!({
        pluginName: 'pi-kit',
        home,
        dryRun: false,
      })
      expect(res.found).toBe(true)
      expect(res.paths).toContain(join(piRoot, 'AGENTS.override.md'))
      expect(res.paths).toContain(join(piRoot, 'AGENTS.md'))
      const overrideAfter = await readFile(
        join(piRoot, 'AGENTS.override.md'),
        'utf8',
      )
      const baseAfter = await readFile(join(piRoot, 'AGENTS.md'), 'utf8')
      expect(overrideAfter.trim()).toBe('Top')
      expect(overrideAfter).not.toContain('agentweave:pi-kit')
      expect(baseAfter.trim()).toBe('Base')
      expect(baseAfter).not.toContain('agentweave:pi-kit')
    })
  })

  describe('Claude Code ${CLAUDE_PLUGIN_DATA} mapping', () => {
    it('rewrites ${PLUGIN_DATA} to ${CLAUDE_PLUGIN_DATA} in MCP & hooks without warnings and round-trips', () => {
      expect(claudeAdapter.build?.pluginSpec?.supportsPluginData).toBe(true)
      expect(claudeAdapter.build?.pluginSpec?.dataVariable).toBe(
        '${CLAUDE_PLUGIN_DATA}',
      )
      expect(BUILTIN_COMPILE_SPECS.claude.dataVariable).toBe(
        '${CLAUDE_PLUGIN_DATA}',
      )
      expect(isPluginPathVariable('CLAUDE_PLUGIN_DATA')).toBe(true)

      const source = readPluginSource({
        files: {
          'plugin.json': encodeJson({ name: 'data-kit', version: '1.0.0' }),
          'mcp.json': encodeJson({
            mcpServers: {
              store: {
                command: 'node',
                args: ['${PLUGIN_ROOT}/srv.mjs', '--db', '${PLUGIN_DATA}/a.db'],
                env: {
                  DATA: '${PLUGIN_DATA}',
                  OTHER: '${PLUGIN_DATA_EXTERNAL}',
                },
              },
            },
          }),
          'hooks.json': encodeJson({
            hooks: {
              SessionStart: [
                {
                  command: 'node',
                  args: ['${PLUGIN_ROOT}/init.mjs', '${PLUGIN_DATA}/state'],
                },
              ],
            },
          }),
        },
      })

      const built = compilePlugin(source, BUILTIN_COMPILE_SPECS.claude)
      expect(built.warnings.filter((w) => w.includes('PLUGIN_DATA'))).toEqual(
        [],
      )

      const mcp = JSON.parse(decodeBase64(built.tree.files['.mcp.json']))
      expect(mcp.mcpServers.store.args).toEqual([
        '${CLAUDE_PLUGIN_ROOT}/srv.mjs',
        '--db',
        '${CLAUDE_PLUGIN_DATA}/a.db',
      ])
      expect(mcp.mcpServers.store.env).toEqual({
        DATA: '${CLAUDE_PLUGIN_DATA}',
        OTHER: '${PLUGIN_DATA_EXTERNAL}',
      })

      const hooks = JSON.parse(
        decodeBase64(built.tree.files['hooks/hooks.json']),
      )
      expect(hooks.hooks.SessionStart[0].hooks[0].command).toBe(
        'node ${CLAUDE_PLUGIN_ROOT}/init.mjs ${CLAUDE_PLUGIN_DATA}/state',
      )

      // Reverse extraction normalizes ${CLAUDE_PLUGIN_DATA} back to ${PLUGIN_DATA}
      const extracted = extractPluginSource(built.tree, 'claude')
      expect(extracted.mcps[0].config.args).toEqual([
        '${PLUGIN_ROOT}/srv.mjs',
        '--db',
        '${PLUGIN_DATA}/a.db',
      ])
      expect(extracted.mcps[0].config.env).toEqual({
        DATA: '${PLUGIN_DATA}',
        OTHER: '${PLUGIN_DATA_EXTERNAL}',
      })
      expect(extracted.hooks?.hooks.SessionStart?.[0].command).toBe(
        'node ${PLUGIN_ROOT}/init.mjs ${PLUGIN_DATA}/state',
      )
    })
  })

  describe('Cursor subagents & mcp.json / .mcp.json compatibility', () => {
    it('preserves readonly: true and model (inherit, fast, concrete) and normalizes back', () => {
      expect(cursorAdapter.build?.pluginSpec?.mcpPath).toBe('mcp.json')

      const inheritAgent = [
        '---',
        'name: reviewer',
        'description: Code reviewer',
        'model: inherit',
        'readonly: true',
        '---',
        '',
        'Review carefully.',
        '',
      ].join('\n')
      const compiledInherit = compileAgentForTarget(
        { id: 'reviewer', content: inheritAgent },
        'cursor',
      )
      expect(compiledInherit).toContain('model: inherit')
      expect(compiledInherit).toContain('readonly: true')

      const concreteAgent = [
        '---',
        'name: planner',
        'description: Planner',
        'model: claude-sonnet-4',
        'readonly: true',
        '---',
        '',
        'Plan tasks.',
        '',
      ].join('\n')
      const compiledConcrete = compileAgentForTarget(
        { id: 'planner', content: concreteAgent },
        'cursor',
      )
      expect(compiledConcrete).toContain('model: claude-sonnet-4')
      expect(compiledConcrete).toContain('readonly: true')

      // Normalization back to canonical preserves readonly: true and model
      const restored = normalizeAgentToCanonical(compiledInherit, 'cursor')
      expect(restored).toContain('readonly: true')
      expect(restored).toContain('model: inherit')

      const normalizedCase = normalizeAgentToCanonical(
        '---\nname: x\nreadonly: TRUE\nmodel: claude-sonnet-4\n---\nBody\n',
        'cursor',
      )
      expect(normalizedCase).toContain('readonly: true')
      expect(normalizedCase).toContain('model: claude-sonnet-4')
    })

    it('extracts both mcp.json and legacy .mcp.json for Cursor plugins', () => {
      const legacyCursor: CoreTree = {
        files: {
          '.cursor-plugin/plugin.json': encodeJson({ name: 'legacy-cur' }),
          '.mcp.json': encodeJson({
            mcpServers: { oldSrv: { url: 'https://legacy.example/mcp' } },
          }),
        },
      }
      const extractedLegacy = extractPluginSource(legacyCursor, 'cursor')
      expect(extractedLegacy.mcps).toHaveLength(1)
      expect(extractedLegacy.mcps[0].id).toBe('oldSrv')

      const modernCursor: CoreTree = {
        files: {
          '.cursor-plugin/plugin.json': encodeJson({ name: 'modern-cur' }),
          'mcp.json': encodeJson({
            mcpServers: { srv: { url: 'https://modern.example/mcp' } },
          }),
          '.mcp.json': encodeJson({
            mcpServers: { srv: { url: 'https://stale.example/mcp' } },
          }),
        },
      }
      const extractedModern = extractPluginSource(modernCursor, 'cursor')
      expect(extractedModern.mcps).toHaveLength(1)
      expect(extractedModern.mcps[0].config.url).toBe(
        'https://modern.example/mcp',
      )
    })
  })

  describe('Codex 1.0.0 schema, extensions["com.openai"], TOML agents, and install/uninstall', () => {
    it('emits 1.0.0 schemas, extensions["com.openai"] with interface & hooks, and valid TOML agents', () => {
      expect(codexAdapter.build?.pluginSpec?.manifestSchema).toBe(
        'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      )
      expect(codexAdapter.build?.pluginSpec?.mcpSchema).toBe(
        'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      )
      expect(codexAdapter.build?.pluginSpec?.agentFormat).toBe('codex-toml')

      const source = readPluginSource({
        files: {
          'plugin.json': encodeJson({
            name: 'codex-kit',
            version: '1.0.0',
            description: 'Codex plugin',
            displayName: 'Codex Kit',
            category: 'DevTools',
            suggestedPrompts: ['Audit this repo'],
            author: { name: 'yliu' },
            logo: './logo.svg',
            extraNoise: true,
          }),
          'mcp.json': encodeJson({
            mcpServers: { docs: { url: 'https://docs.example/mcp' } },
          }),
          'hooks.json': encodeJson({
            hooks: { Stop: [{ command: '${PLUGIN_ROOT}/stop.sh' }] },
          }),
          'agents/auditor.md': encodeBase64(
            [
              '---',
              'name: auditor',
              'description: Read-only security auditor',
              'model: powerful',
              'readonly: true',
              '---',
              '',
              'Line 1 with "quotes" and \\backslash\\',
              'Line 2 with """triple""" quotes.',
              '',
            ].join('\n'),
          ),
          'agents/coder.md': encodeBase64(
            [
              '---',
              'name: coder',
              'description: Concrete model coder',
              'model: gpt-5.4',
              'model_reasoning_effort: high',
              '---',
              '',
              'Write clean code.',
              '',
            ].join('\n'),
          ),
        },
      })

      const built = compilePlugin(source, BUILTIN_COMPILE_SPECS.codex)
      const manifest = JSON.parse(decodeBase64(built.tree.files['plugin.json']))

      // Top-level strictly Agent Plugins 1.0.0 allowed fields (Codex CLI whitelist)
      expect(manifest.$schema).toBe(
        'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      )
      expect(manifest.interface).toBeUndefined()
      expect(manifest.suggestedPrompts).toBeUndefined()
      expect(manifest.category).toBeUndefined()
      expect(manifest.displayName).toBeUndefined()
      expect(manifest.logo).toBeUndefined()
      expect(manifest.extraNoise).toBeUndefined()
      expect(manifest.extensions).toEqual({
        'com.openai': {
          interface: {
            displayName: 'Codex Kit',
            shortDescription: 'Codex plugin',
            developerName: 'yliu',
            category: 'DevTools',
            defaultPrompt: ['Audit this repo'],
          },
          hooks: './hooks/hooks.json',
        },
      })

      const mcp = JSON.parse(decodeBase64(built.tree.files['mcp.json']))
      expect(mcp.$schema).toBe(
        'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      )

      // No agents/*.md emitted; codex-agents/*.toml emitted instead
      expect(built.tree.files['agents/auditor.md']).toBeUndefined()
      expect(built.tree.files['agents/coder.md']).toBeUndefined()

      const auditorToml = decodeBase64(
        built.tree.files['codex-agents/auditor.toml'],
      )
      expect(auditorToml.split('\n')[0]).toBe(
        codexAgentManagedHeader('codex-kit'),
      )
      expect(auditorToml).toContain('name = "auditor"')
      expect(auditorToml).toContain(
        'description = "Read-only security auditor"',
      )
      expect(auditorToml).toContain('model_reasoning_effort = "high"')
      expect(auditorToml).toContain('[features]\nshell_tool = false')
      const parsedAuditor = parseCodexAgentToml(auditorToml)
      expect(parsedAuditor.developer_instructions?.trim()).toBe(
        'Line 1 with "quotes" and \\backslash\\\nLine 2 with """triple""" quotes.',
      )
      expect(parsedAuditor.shellToolDisabled).toBe(true)

      const coderToml = decodeBase64(
        built.tree.files['codex-agents/coder.toml'],
      )
      expect(coderToml).toContain('model = "gpt-5.4"')
      expect(coderToml).toContain('model_reasoning_effort = "high"')
      expect(coderToml).not.toContain('[features]')

      // Round-trip extraction restores agents, interface metadata, and hooks cleanly
      const extracted = extractPluginSource(built.tree, 'codex')
      expect(extracted.meta.displayName).toBe('Codex Kit')
      expect(extracted.meta.category).toBe('DevTools')
      expect(extracted.meta.suggestedPrompts).toEqual(['Audit this repo'])
      expect(extracted.meta.extra).toBeUndefined()
      expect(extracted.hooks?.hooks.Stop?.[0].command).toBe(
        '${PLUGIN_ROOT}/stop.sh',
      )
      const restoredAuditor = extracted.agents.find((a) => a.id === 'auditor')!
      expect(restoredAuditor.content).toContain('model: powerful')
      expect(restoredAuditor.content).toContain('readonly: true')
      expect(restoredAuditor.content).toContain(
        'Line 1 with "quotes" and \\backslash\\',
      )
      expect(restoredAuditor.content).toContain(
        'Line 2 with """triple""" quotes.',
      )
      const restoredCoder = extracted.agents.find((a) => a.id === 'coder')!
      expect(restoredCoder.content).toContain('model: gpt-5.4')
      expect(restoredCoder.content).toContain('model_reasoning_effort: high')

      // Serialized canonical source parses with 0 warnings
      const reparsed = readPluginSource(serializePluginSource(extracted))
      expect(reparsed.warnings).toBeUndefined()
    })

    it('omits hooks from extensions["com.openai"] when plugin has no hooks and emits copy-files only when agents exist', async () => {
      const noAgentsSource = readPluginSource({
        files: {
          'plugin.json': encodeJson({ name: 'plain-codex', version: '1.0.0' }),
          'skills/s/SKILL.md': encodeBase64('---\nname: s\n---\nHi\n'),
        },
      })
      const builtPlain = compilePlugin(
        noAgentsSource,
        BUILTIN_COMPILE_SPECS.codex,
      )
      const manifestPlain = JSON.parse(
        decodeBase64(builtPlain.tree.files['plugin.json']),
      )
      expect(manifestPlain.extensions).toBeUndefined()

      const planNoAgents = await resolveTargetInstallPlan(
        'codex',
        noAgentsSource,
        undefined,
        [],
      )
      expect(planNoAgents.steps.some((s) => s.type === 'copy-files')).toBe(
        false,
      )

      const withAgentsSource = readPluginSource({
        files: {
          'plugin.json': encodeJson({ name: 'agent-codex', version: '1.0.0' }),
          'agents/a.md': encodeBase64(
            '---\nname: a\ndescription: A\n---\nDo A.\n',
          ),
        },
      })
      const planWithAgents = await resolveTargetInstallPlan(
        'codex',
        withAgentsSource,
        undefined,
        [],
      )
      expect(planWithAgents.steps).toContainEqual({
        type: 'copy-files',
        from: 'codex-agents',
        to: '{{codexRoot}}/agents',
        managedMarker: codexAgentManagedHeader('agent-codex'),
      })
    })

    it('uninstall removes only managed Codex agent .toml files owned by the plugin', async () => {
      const home = await makeTempDir('codex-uninstall-')
      const agentsDir = join(home, '.codex/agents')
      await mkdir(agentsDir, { recursive: true })
      const ownedToml = compileAgentToCodexToml(
        {
          id: 'auditor',
          content: '---\nname: auditor\ndescription: Audit\n---\nCheck.\n',
        },
        'my-kit',
      )
      const otherPluginToml = compileAgentToCodexToml(
        {
          id: 'helper',
          content: '---\nname: helper\ndescription: Help\n---\nHelp.\n',
        },
        'other-kit',
      )
      const userToml =
        'name = "custom"\ndescription = "User owned"\ndeveloper_instructions = "Keep me"\n'

      await writeFile(join(agentsDir, 'auditor.toml'), ownedToml)
      await writeFile(join(agentsDir, 'helper.toml'), otherPluginToml)
      await writeFile(join(agentsDir, 'custom.toml'), userToml)

      const res = await codexAdapter.installer!.uninstall!({
        pluginName: 'my-kit',
        home,
        dryRun: false,
        mode: 'inspect',
      })
      expect(res.found).toBe(true)
      expect(res.paths).toContain(join(agentsDir, 'auditor.toml'))
      expect(res.paths).not.toContain(join(agentsDir, 'helper.toml'))
      expect(res.paths).not.toContain(join(agentsDir, 'custom.toml'))

      await expect(
        readFile(join(agentsDir, 'auditor.toml'), 'utf8'),
      ).rejects.toThrow()
      expect(await readFile(join(agentsDir, 'helper.toml'), 'utf8')).toBe(
        otherPluginToml,
      )
      expect(await readFile(join(agentsDir, 'custom.toml'), 'utf8')).toBe(
        userToml,
      )
    })
  })

  describe('Antigravity $schema & MCP variables passthrough', () => {
    it('sets official Antigravity $schema and preserves/encodes MCP variables', () => {
      expect(antigravityAdapter.build?.pluginSpec?.manifestSchema).toBe(
        'https://antigravity.google/schemas/v1/plugin.json',
      )

      const variables = {
        REGION: { description: 'AWS region', default: 'us-east-1' },
      }
      const normalized = normalizeStandardMcpServer({
        url: 'https://api.example.com/mcp',
        variables,
      })
      expect(normalized.variables).toEqual(variables)

      const encodedAgy = encodeStandardMcpForVariant(
        'api',
        { url: 'https://api.example.com/mcp', variables },
        'antigravity',
      )
      expect(encodedAgy).toEqual({
        serverUrl: 'https://api.example.com/mcp',
        variables,
      })

      const encodedStdioAgy = encodeStandardMcpForVariant(
        'cli',
        { command: 'node', args: ['srv.js'], variables },
        'antigravity',
      )
      expect(encodedStdioAgy).toEqual({
        command: 'node',
        args: ['srv.js'],
        variables,
      })

      const source = readPluginSource({
        files: {
          'plugin.json': encodeJson({ name: 'agy-kit', version: '1.0.0' }),
          'mcp.json': encodeJson({
            mcpServers: {
              api: { url: 'https://api.example.com/mcp', variables },
            },
          }),
        },
      })
      const built = compilePlugin(source, BUILTIN_COMPILE_SPECS.antigravity)
      const manifest = JSON.parse(decodeBase64(built.tree.files['plugin.json']))
      expect(manifest.$schema).toBe(
        'https://antigravity.google/schemas/v1/plugin.json',
      )
      const mcp = JSON.parse(decodeBase64(built.tree.files['mcp_config.json']))
      expect(mcp.mcpServers.api.variables).toEqual(variables)

      // Round-trip extraction keeps variables at top level (not under options.antigravity)
      const extracted = extractPluginSource(built.tree, 'antigravity')
      expect(extracted.mcps[0].config.variables).toEqual(variables)
      expect(extracted.mcps[0].config.options).toBeUndefined()
    })

    it('extracts multi-platform third-party repos using native manifest metadata without leaking dangling hooks fields', () => {
      const extracted = extractPluginSource(
        {
          files: {
            'plugin.json': encodeJson({ name: 'multi-kit' }),
            '.codex-plugin/plugin.json': encodeJson({
              name: 'multi-kit',
              version: '2.4.0',
              description: 'Multi-agent toolkit',
              skills: './skills/',
              hooks: './hooks/codex-hooks.json',
            }),
            '.cursor/rules/multi-kit.mdc': encodeBase64(
              '---\nalwaysApply: true\n---\nRule body\n',
            ),
            'hooks/codex-hooks.json': encodeJson({
              hooks: {
                SessionStart: [
                  {
                    matcher: 'startup',
                    hooks: [
                      {
                        type: 'command',
                        command: 'node hooks/start.js',
                        statusMessage: 'Starting',
                      },
                    ],
                  },
                ],
              },
            }),
            'skills/demo/SKILL.md': encodeBase64(
              '---\nname: demo\ndescription: Demo\n---\nHi\n',
            ),
          },
        },
        'codex',
      )

      expect(extracted.meta.version).toBe('2.4.0')
      expect(extracted.meta.description).toBe('Multi-agent toolkit')
      expect(extracted.meta.extra?.hooks).toBeUndefined()
      expect(
        extracted.platforms.cursor?.files['rules/multi-kit.mdc'],
      ).toBeDefined()
      expect(
        extracted.platforms.codex?.files['hooks/codex-hooks.json'],
      ).toBeDefined()
    })
  })
})
