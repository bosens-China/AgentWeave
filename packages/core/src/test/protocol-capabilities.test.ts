import { describe, expect, it } from 'vitest'
import {
  BUILTIN_COMPILE_SPECS,
  OFFICIAL_ADAPTERS,
  compilePlugin,
  compileAgentForTarget,
  parseAgentFrontmatter,
  decodeBase64,
  encodeBase64,
  encodeJson,
  extractPluginSource,
  formatRulesForInstructionBlock,
  readPluginSource,
  resolveTargetInstallPlan,
  serializePluginSource,
  type CoreTree,
} from '../index.js'

describe('standard protocol capabilities: path vars, conditional rules, subagent translation, portable hooks, Pi limited support, and shared assets extraction', () => {
  it('rewrites ${CURSOR_PLUGIN_ROOT} and preserves ${PLUGIN_DATA} cleanly across targets and round-trips', () => {
    const sourceTree: CoreTree = {
      files: {
        'plugin.json': encodeJson({ name: 'path-kit', version: '1.0.0' }),
        'mcp.json': encodeJson({
          mcpServers: {
            helper: {
              command: 'node',
              args: [
                '${PLUGIN_ROOT}/scripts/server.mjs',
                '--cache',
                '${PLUGIN_DATA}/cache',
              ],
              env: {
                API_KEY: '${MY_SECRET}',
                DATA_DIR: '${PLUGIN_DATA}',
              },
            },
          },
        }),
      },
    }

    const source = readPluginSource(sourceTree)

    const cursor = compilePlugin(source, BUILTIN_COMPILE_SPECS.cursor)
    const cursorMcp = JSON.parse(decodeBase64(cursor.tree.files['mcp.json']))
    expect(cursorMcp.mcpServers.helper.args).toEqual([
      '${CURSOR_PLUGIN_ROOT}/scripts/server.mjs',
      '--cache',
      '${PLUGIN_DATA}/cache',
    ])
    expect(cursorMcp.mcpServers.helper.env).toEqual({
      API_KEY: '${env:MY_SECRET}',
      DATA_DIR: '${PLUGIN_DATA}',
    })

    const agy = compilePlugin(source, BUILTIN_COMPILE_SPECS.antigravity)
    const agyMcp = JSON.parse(decodeBase64(agy.tree.files['mcp_config.json']))
    expect(agyMcp.mcpServers.helper.args).toEqual([
      '${PLUGIN_ROOT}/scripts/server.mjs',
      '--cache',
      '${PLUGIN_DATA}/cache',
    ])

    // Round-trip extraction from Cursor normalizes ${CURSOR_PLUGIN_ROOT} back to ${PLUGIN_ROOT}
    const extracted = extractPluginSource(cursor.tree, 'cursor')
    expect(extracted.mcps[0].config.args).toEqual([
      '${PLUGIN_ROOT}/scripts/server.mjs',
      '--cache',
      '${PLUGIN_DATA}/cache',
    ])
  })

  it('compiles portable YAML conditional rules natively to both Cursor (.mdc) and Antigravity (rules/*.md) and round-trips losslessly', () => {
    const sourceTree: CoreTree = {
      files: {
        'plugin.json': encodeJson({ name: 'rule-kit', version: '1.0.0' }),
        'rules/base.md': encodeBase64('Always write clean tests.\n'),
        'rules/ts.md': encodeBase64(
          [
            '---',
            'description: TypeScript strict conventions',
            'globs: "**/*.ts, **/*.tsx"',
            'alwaysApply: false',
            '---',
            '',
            'Avoid using any.',
            '',
          ].join('\n'),
        ),
        'rules/security.md': encodeBase64(
          [
            '---',
            'description: Security checklist for auth changes',
            'alwaysApply: false',
            '---',
            '',
            'Validate all inputs.',
            '',
          ].join('\n'),
        ),
      },
    }

    const source = readPluginSource(sourceTree)
    expect(source.warnings).toBeUndefined()
    expect(source.rules.map((r) => r.id)).toEqual(['base', 'security', 'ts'])

    // Cursor emits .mdc files with full conditional frontmatter
    const cursor = compilePlugin(source, BUILTIN_COMPILE_SPECS.cursor)
    const cursorTs = decodeBase64(cursor.tree.files['rules/ts.mdc'])
    expect(cursorTs).toContain('description: "TypeScript strict conventions"')
    expect(cursorTs).toContain('globs: "**/*.ts, **/*.tsx"')
    expect(cursorTs).toContain('alwaysApply: false')
    expect(cursorTs).toContain('Avoid using any.')

    // Antigravity emits rules/AGENTS.md for always-on + named rules/<id>.md for conditional triggers
    const agy = compilePlugin(source, BUILTIN_COMPILE_SPECS.antigravity)
    expect(decodeBase64(agy.tree.files['rules/AGENTS.md'])).toBe(
      'Always write clean tests.\n',
    )
    const agyTs = decodeBase64(agy.tree.files['rules/ts.md'])
    expect(agyTs).toContain('trigger: glob')
    expect(agyTs).toContain('globs: "**/*.ts, **/*.tsx"')
    expect(agyTs).toContain('description: "TypeScript strict conventions"')
    expect(agyTs).toContain('Avoid using any.')

    const agySec = decodeBase64(agy.tree.files['rules/security.md'])
    expect(agySec).toContain('trigger: model_decision')
    expect(agySec).toContain(
      'description: "Security checklist for auth changes"',
    )
    expect(agySec).toContain('Validate all inputs.')

    // Global instruction block fallback annotates glob scope cleanly
    const fallbackText = formatRulesForInstructionBlock(source.rules)
    expect(fallbackText).toContain('> 适用范围：**/*.ts, **/*.tsx')
    expect(fallbackText).toContain('Avoid using any.')

    // Round-trip: Antigravity -> extract -> serialize -> readPluginSource (0 warnings) -> Cursor
    const extractedFromAgy = extractPluginSource(agy.tree, 'antigravity')
    const reparsed = readPluginSource(serializePluginSource(extractedFromAgy))
    expect(reparsed.warnings).toBeUndefined()
    const recompiledCursor = compilePlugin(
      reparsed,
      BUILTIN_COMPILE_SPECS.cursor,
    )
    expect(decodeBase64(recompiledCursor.tree.files['rules/ts.mdc'])).toContain(
      'globs: "**/*.ts, **/*.tsx"',
    )
    expect(
      decodeBase64(recompiledCursor.tree.files['rules/security.mdc']),
    ).toContain('alwaysApply: false')
  })

  it('translates portable subagent frontmatter (model tiers & readonly) across Claude, Antigravity, Cursor, and Codex', () => {
    const sourceTree: CoreTree = {
      files: {
        'plugin.json': encodeJson({ name: 'agent-kit', version: '1.0.0' }),
        'agents/auditor.md': encodeBase64(
          [
            '---',
            'description: Read-only security auditor',
            'model: powerful',
            'readonly: true',
            '---',
            '',
            'Inspect diffs for security bugs.',
            '',
          ].join('\n'),
        ),
      },
    }

    const source = readPluginSource(sourceTree)

    const claudeAgent = decodeBase64(
      compilePlugin(source, BUILTIN_COMPILE_SPECS.claude).tree.files[
        'agents/auditor.md'
      ],
    )
    expect(claudeAgent).toContain('name: auditor')
    expect(claudeAgent).toContain('model: opus')
    expect(claudeAgent).toContain(
      'disallowedTools: "Write, Edit, MultiEdit, Bash"',
    )
    expect(claudeAgent).not.toContain('readonly:')

    const agyAgent = decodeBase64(
      compilePlugin(source, BUILTIN_COMPILE_SPECS.antigravity).tree.files[
        'agents/auditor.md'
      ],
    )
    expect(agyAgent).toContain('name: auditor')
    expect(agyAgent).toContain('model: pro')
    expect(agyAgent).toContain('commandExecutionPolicy: off')
    expect(agyAgent).toContain('- read_file')
    expect(agyAgent).not.toContain('readonly:')

    const cursorAgent = decodeBase64(
      compilePlugin(source, BUILTIN_COMPILE_SPECS.cursor).tree.files[
        'agents/auditor.md'
      ],
    )
    expect(cursorAgent).toContain('name: auditor')
    expect(cursorAgent).toContain('description: "Read-only security auditor"')
    expect(cursorAgent).not.toContain('model:')
    expect(cursorAgent).toContain('readonly: true')
  })

  it('compiles portable hooks.json across Codex, Claude, Cursor, and Antigravity while letting platform overlays override', () => {
    const sourceTree: CoreTree = {
      files: {
        'plugin.json': encodeJson({ name: 'hook-kit', version: '1.0.0' }),
        'hooks.json': encodeJson({
          description: 'Security guardrails',
          hooks: {
            SessionStart: [
              { command: 'node', args: ['${PLUGIN_ROOT}/scripts/init.mjs'] },
            ],
            UserPromptSubmit: [
              {
                command: '${PLUGIN_ROOT}/scripts/check-prompt.sh',
                timeout: 10,
              },
            ],
            PreToolUse: [
              {
                matcher: 'Bash|Write',
                command: 'node',
                args: ['${PLUGIN_ROOT}/scripts/guard.mjs', '--strict'],
                timeout: 15,
              },
            ],
            PostToolUse: [
              {
                matcher: 'Write',
                command: '${PLUGIN_ROOT}/scripts/format.sh',
              },
            ],
            Stop: [{ command: '${PLUGIN_ROOT}/scripts/verify.sh' }],
          },
        }),
        'scripts/guard.mjs': encodeBase64('console.log("{}")\n'),
        '.claude/hooks/hooks.json': encodeJson({
          hooks: { CustomClaudeOverride: [] },
        }),
      },
    }

    const source = readPluginSource(sourceTree)
    expect(source.warnings).toBeUndefined()
    expect(source.hooks?.hooks.PreToolUse).toHaveLength(1)

    // Codex
    const codex = compilePlugin(source, BUILTIN_COMPILE_SPECS.codex)
    const codexHooks = JSON.parse(
      decodeBase64(codex.tree.files['hooks/hooks.json']),
    )
    expect(codexHooks.description).toBe('Security guardrails')
    expect(codexHooks.hooks.PreToolUse[0]).toEqual({
      matcher: 'Bash|Write',
      hooks: [
        {
          type: 'command',
          command: 'node ${PLUGIN_ROOT}/scripts/guard.mjs --strict',
          timeout: 15,
        },
      ],
    })

    // Cursor
    const cursor = compilePlugin(source, BUILTIN_COMPILE_SPECS.cursor)
    const cursorHooks = JSON.parse(
      decodeBase64(cursor.tree.files['hooks/hooks.json']),
    )
    expect(cursorHooks.hooks.sessionStart[0].command).toBe(
      'node ${CURSOR_PLUGIN_ROOT}/scripts/init.mjs',
    )
    expect(cursorHooks.hooks.beforeSubmitPrompt[0].command).toBe(
      '${CURSOR_PLUGIN_ROOT}/scripts/check-prompt.sh',
    )
    expect(cursorHooks.hooks.preToolUse[0]).toMatchObject({
      matcher: 'Bash|Write',
      command: 'node ${CURSOR_PLUGIN_ROOT}/scripts/guard.mjs --strict',
      timeout: 15,
    })
    expect(cursorHooks.hooks.stop[0].command).toBe(
      '${CURSOR_PLUGIN_ROOT}/scripts/verify.sh',
    )

    // Antigravity
    const agy = compilePlugin(source, BUILTIN_COMPILE_SPECS.antigravity)
    const agyHooks = JSON.parse(decodeBase64(agy.tree.files['hooks.json']))
    expect(agyHooks['hook-kit'].enabled).toBe(true)
    expect(agyHooks['hook-kit'].SessionStart[0].command).toBe(
      'node ./scripts/init.mjs',
    )
    expect(agyHooks['hook-kit'].PreInvocation[0].command).toBe(
      './scripts/check-prompt.sh',
    )
    expect(agyHooks['hook-kit'].PreToolUse[0]).toEqual({
      matcher: 'Bash|Write',
      hooks: [
        {
          type: 'command',
          command: 'node ./scripts/guard.mjs --strict',
          timeout: 15,
        },
      ],
    })

    // Platform overlay (.claude/hooks/hooks.json) wins over compiled standard hooks
    const claude = compilePlugin(source, BUILTIN_COMPILE_SPECS.claude)
    const claudeHooks = JSON.parse(
      decodeBase64(claude.tree.files['hooks/hooks.json']),
    )
    expect(claudeHooks.hooks).toHaveProperty('CustomClaudeOverride')

    // Round-trip serialization preserves hooks.json
    const serialized = serializePluginSource(source)
    expect(serialized.files['hooks.json']).toBeDefined()
  })

  it('keeps Pi adapter in clean limited-support mode: auto-registers .pi/extensions & prompts, avoids empty packages, warns on unsupported hooks/agents', async () => {
    const piAdapter = OFFICIAL_ADAPTERS.find((a) => a.id === 'pi')!

    // Case 1: Pi extension + prompt overlay (without skills) IS supported and auto-registered in package.json
    const extOnlySource = readPluginSource({
      files: {
        'plugin.json': encodeJson({
          name: 'pi-guard',
          version: '1.2.0',
          description: 'Pi guard extension',
        }),
        'agents/helper.md': encodeBase64('# Helper\n'),
        'hooks.json': encodeJson({
          hooks: { Stop: [{ command: './scripts/stop.sh' }] },
        }),
        '.pi/extensions/guard.ts': encodeBase64('export default () => {}\n'),
        '.pi/prompts/audit.md': encodeBase64('Audit this file.\n'),
        '.pi/package.json': encodeJson({
          pi: { changelogPath: './CHANGELOG.md' },
        }),
      },
    })

    const compiled = await piAdapter.compile!(extOnlySource, {} as never)
    const pkg = JSON.parse(decodeBase64(compiled.tree.files['package.json']))
    expect(pkg.name).toBe('pi-guard')
    expect(pkg.version).toBe('1.2.0')
    expect(pkg.pi).toEqual({
      extensions: ['./extensions'],
      prompts: ['./prompts'],
      changelogPath: './CHANGELOG.md',
    })
    expect(compiled.warnings.some((w) => w.includes('子智能体'))).toBe(true)
    expect(compiled.warnings.some((w) => w.includes('hooks.json'))).toBe(true)

    const extPlan = await resolveTargetInstallPlan(
      'pi',
      extOnlySource,
      piAdapter,
      [],
    )
    expect(extPlan.supported).toBe(true)
    expect(extPlan.steps.map((s) => s.type)).toEqual([
      'copy-dir',
      'register-json-array',
    ])

    // Case 2: MCP + Rules only (no skills, no .pi/ payload) does NOT create an empty Pi local package
    const mcpRulesSource = readPluginSource({
      files: {
        'plugin.json': encodeJson({ name: 'mcp-rules-only', version: '1.0.0' }),
        'mcp.json': encodeJson({
          mcpServers: { docs: { url: 'https://docs.example.com/mcp' } },
        }),
        'rules/style.md': encodeBase64('Keep it clean.\n'),
      },
    })
    const mcpRulesPlan = await resolveTargetInstallPlan(
      'pi',
      mcpRulesSource,
      piAdapter,
      [],
    )
    expect(mcpRulesPlan.supported).toBe(true)
    expect(mcpRulesPlan.steps.map((s) => s.type)).toEqual([
      'merge-json',
      'upsert-instruction-block',
    ])
  })

  it('preserves shared non-dot assets (scripts, assets, README) across targets during native plugin extraction', () => {
    const claudeNative: CoreTree = {
      files: {
        '.claude-plugin/plugin.json': encodeJson({
          name: 'ops-kit',
          version: '1.0.0',
        }),
        'skills/audit/SKILL.md': encodeBase64(
          '---\nname: audit\ndescription: Audit\n---\nCheck logs.\n',
        ),
        'scripts/helper.sh': encodeBase64('#!/bin/sh\necho ok\n'),
        'assets/logo.svg': encodeBase64('<svg/>'),
        'README.md': encodeBase64('# Ops Kit\n'),
        'hooks/hooks.json': encodeJson({ hooks: { Stop: [] } }),
        'commands/deploy.md': encodeBase64('# Deploy\n'),
      },
      modes: {
        'scripts/helper.sh': 0o755,
      },
    }

    const extracted = extractPluginSource(claudeNative, 'claude')
    expect(Object.keys(extracted.assets?.files ?? {}).sort()).toEqual([
      'README.md',
      'assets/logo.svg',
      'scripts/helper.sh',
    ])
    expect(extracted.assets?.modes?.['scripts/helper.sh']).toBe(0o755)
    expect(Object.keys(extracted.platforms.claude?.files ?? {}).sort()).toEqual(
      ['commands/deploy.md', 'hooks/hooks.json'],
    )

    // Compiling extracted source to Antigravity retains shared assets while keeping Claude hooks out
    const agy = compilePlugin(extracted, BUILTIN_COMPILE_SPECS.antigravity)
    expect(agy.tree.files['scripts/helper.sh']).toBeDefined()
    expect(agy.tree.modes?.['scripts/helper.sh']).toBe(0o755)
    expect(agy.tree.files['assets/logo.svg']).toBeDefined()
    expect(agy.tree.files['README.md']).toBeDefined()
    expect(agy.tree.files['hooks/hooks.json']).toBeUndefined()
    expect(agy.tree.files['commands/deploy.md']).toBeUndefined()
  })

  it('round-trips built outputs from Codex, Claude, Cursor, and Antigravity back into canonical source (MCP env vars, agents, portable hooks, conditional rules, and shared assets)', () => {
    const canonicalTree: CoreTree = {
      files: {
        'plugin.json': encodeJson({
          name: 'roundtrip-kit',
          version: '1.0.0',
          description: 'Full canonical plugin',
        }),
        'skills/audit/SKILL.md': encodeBase64(
          '---\nname: audit\ndescription: Audit code\n---\nCheck everything.\n',
        ),
        'mcp.json': encodeJson({
          mcpServers: {
            helper: {
              command: 'node',
              args: [
                '${PLUGIN_ROOT}/scripts/server.mjs',
                '--data',
                '${PLUGIN_DATA}/db',
              ],
              env: {
                API_KEY: '${TEAM_TOKEN}',
                DATA_DIR: '${PLUGIN_DATA}',
              },
            },
          },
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
            'Audit PRs carefully.',
            '',
          ].join('\n'),
        ),
        'rules/base.md': encodeBase64('Always add tests.\n'),
        'rules/ts.md': encodeBase64(
          [
            '---',
            'description: TS conventions',
            'globs: "**/*.ts"',
            'alwaysApply: false',
            '---',
            '',
            'Avoid any.',
            '',
          ].join('\n'),
        ),
        'hooks.json': encodeJson({
          hooks: {
            SessionStart: [{ command: '${PLUGIN_ROOT}/scripts/init.sh' }],
            UserPromptSubmit: [{ command: '${PLUGIN_ROOT}/scripts/prompt.sh' }],
            PreToolUse: [
              {
                matcher: 'Bash|Write',
                command: '${PLUGIN_ROOT}/scripts/guard.sh',
                timeout: 15,
              },
            ],
            PostToolUse: [{ command: '${PLUGIN_ROOT}/scripts/post.sh' }],
            Stop: [{ command: '${PLUGIN_ROOT}/scripts/stop.sh' }],
          },
        }),
        'scripts/guard.sh': encodeBase64('#!/bin/sh\necho "{}"\n'),
        'README.md': encodeBase64('# Roundtrip Kit\n'),
      },
      modes: {
        'scripts/guard.sh': 0o755,
      },
    }

    const original = readPluginSource(canonicalTree)
    expect(original.warnings).toBeUndefined()

    for (const targetId of [
      'codex',
      'claude',
      'cursor',
      'antigravity',
    ] as const) {
      const built = compilePlugin(original, BUILTIN_COMPILE_SPECS[targetId])
      const extracted = extractPluginSource(built.tree, targetId)
      const serialized = serializePluginSource(extracted)
      const reparsed = readPluginSource(serialized)

      expect(reparsed.warnings).toBeUndefined()
      expect(reparsed.meta.name).toBe('roundtrip-kit')
      expect(reparsed.skills.map((s) => s.id)).toEqual(['audit'])

      // MCP normalizes ${CURSOR_PLUGIN_ROOT}, ${CLAUDE_PLUGIN_ROOT}, and ${env:TEAM_TOKEN} back to canonical syntax
      expect(reparsed.mcps[0].config.args).toEqual([
        '${PLUGIN_ROOT}/scripts/server.mjs',
        '--data',
        '${PLUGIN_DATA}/db',
      ])
      expect(reparsed.mcps[0].config.env).toEqual({
        API_KEY: '${TEAM_TOKEN}',
        DATA_DIR: '${PLUGIN_DATA}',
      })

      // Portable hooks round-trip losslessly from ALL 4 platforms!
      expect(reparsed.hooks?.hooks.SessionStart?.[0].command).toBe(
        '${PLUGIN_ROOT}/scripts/init.sh',
      )
      expect(reparsed.hooks?.hooks.UserPromptSubmit?.[0].command).toBe(
        '${PLUGIN_ROOT}/scripts/prompt.sh',
      )
      expect(reparsed.hooks?.hooks.PreToolUse?.[0]).toEqual({
        matcher:
          targetId === 'codex' || targetId === 'claude'
            ? '@shell|Write'
            : 'Bash|Write',
        command: '${PLUGIN_ROOT}/scripts/guard.sh',
        timeout: 15,
      })
      expect(reparsed.hooks?.hooks.PostToolUse?.[0].command).toBe(
        '${PLUGIN_ROOT}/scripts/post.sh',
      )
      expect(reparsed.hooks?.hooks.Stop?.[0].command).toBe(
        '${PLUGIN_ROOT}/scripts/stop.sh',
      )
      expect(reparsed.platforms[targetId]).toBeUndefined()

      // Shared scripts & docs stay in assets
      expect(reparsed.assets?.files['scripts/guard.sh']).toBeDefined()
      expect(reparsed.assets?.modes?.['scripts/guard.sh']).toBe(0o755)
      expect(reparsed.assets?.files['README.md']).toBeDefined()

      // Claude & Antigravity preserve model tier & readonly round-trip losslessly
      if (targetId === 'claude' || targetId === 'antigravity') {
        expect(reparsed.agents[0].content).toContain('model: powerful')
        expect(reparsed.agents[0].content).toContain('readonly: true')
      }

      // Cursor & Antigravity preserve conditional rules round-trip losslessly
      if (targetId === 'cursor' || targetId === 'antigravity') {
        const tsRule = reparsed.rules.find((r) => r.id === 'ts')
        expect(tsRule?.content).toContain('globs: "**/*.ts"')
        expect(tsRule?.content).toContain('alwaysApply: false')
      }
    }
  })
})

it('preserves YAML block scalars across agent model translation and leaves complex frontmatter intact', () => {
  for (const header of ['|', '>-', '|+', '>']) {
    const content = `---\nname: helper\ndescription: ${header}\n  First line\n  Second: line\n\n  New paragraph\nmodel: balanced\n---\nBody\n`
    const result = compileAgentForTarget({ id: 'helper', content }, 'claude')
    const fields = parseAgentFrontmatter(result).fields
    expect(fields.model).toBe('sonnet')
    expect(fields.description).toBe(
      parseAgentFrontmatter(content).fields.description,
    )
    expect(fields.description).toContain('Second: line')
    expect(fields.description).toContain('New paragraph')
  }
  const content =
    '---\nname: helper\nmetadata:\n  nested: preserved\n---\nBody\n'
  expect(compileAgentForTarget({ id: 'helper', content }, 'claude')).toBe(
    content,
  )
})

it('keeps rule opt-out across source serialization', () => {
  const source = readPluginSource(
    {
      files: {
        'plugin.json': encodeJson({ name: 'disabled' }),
        'rules/r.md': encodeBase64('Rule'),
      },
    },
    { config: { rules: false } },
  )
  const restored = extractPluginSource(serializePluginSource(source), 'codex')
  expect(restored.config.rules.fallbackToInstructions).toBe(false)
})
