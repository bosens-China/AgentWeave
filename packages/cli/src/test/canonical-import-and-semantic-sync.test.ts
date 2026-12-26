import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { encodeBase64 as b64, encodeJson } from '@agentweave/core'
import { codexAgentManagedHeader } from '@agentweave/protocol/node'
import { semanticTreeFingerprint } from '../adapters/canonical-fingerprint.js'
import { canonicalizeImportedPlugin } from '../central/plugin/canonicalize.js'
import { pluginFromFiles } from '../central/plugin/plugin.js'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

const temps: string[] = []

afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

describe('silent canonical import, MCP platform-option preservation, and strict-parse semantic fingerprinting', () => {
  it('silently canonicalizes a local Antigravity plugin on import, preserves platform MCP options, and avoids false drift on formatting-only differences', async () => {
    const home = await mkdtemp(join(tmpdir(), 'aw-canon-import-'))
    temps.push(home)
    const root = join(home, 'AgentWeave')
    const service = createService({ home, root })

    await installFixtureAgents(home, 'antigravity', 'cursor')

    const agyPlugin = join(home, '.gemini/config/plugins/cloud-kit')
    await mkdir(join(agyPlugin, 'skills/deploy'), { recursive: true })
    await mkdir(join(agyPlugin, 'rules'), { recursive: true })
    await mkdir(join(agyPlugin, 'scripts'), { recursive: true })

    // Deliberately use 4-space indentation, non-canonical key order, and CRLF line endings
    await writeFile(
      join(agyPlugin, 'plugin.json'),
      '{\n    "version": "1.2.0",\n    "description": "Cloud kit",\n    "name": "cloud-kit"\n}\n',
    )
    await writeFile(
      join(agyPlugin, 'skills/deploy/SKILL.md'),
      '---\r\nname: deploy\r\ndescription: Deploy app\r\n---\r\n\r\nDeploy safely.\r\n\r\n',
    )
    await writeFile(
      join(agyPlugin, 'mcp_config.json'),
      JSON.stringify(
        {
          mcpServers: {
            cloud: {
              timeoutSeconds: 45,
              oauth: { clientId: 'agy-client' },
              serverUrl: 'https://mcp.cloud.example/v1',
            },
          },
        },
        null,
        4,
      ),
    )
    await writeFile(
      join(agyPlugin, 'rules/ts.md'),
      '---\r\ntrigger: glob\r\nglobs: "**/*.ts"\r\ndescription: TS guard\r\n---\r\n\r\nPrefer const.\r\n',
    )
    await writeFile(
      join(agyPlugin, 'hooks.json'),
      JSON.stringify(
        {
          'cloud-kit': {
            enabled: true,
            Stop: [{ type: 'command', command: './scripts/stop.sh' }],
          },
        },
        null,
        4,
      ),
    )
    await writeFile(
      join(agyPlugin, 'scripts/stop.sh'),
      '#!/bin/sh\necho "{}"\n',
    )

    // 1. Scan & import from Antigravity
    const scan1 = await service.run('scan', { targetIds: ['antigravity'] })
    const candidate = scan1.candidates.find(
      (c) => c.resource.kind === 'plugin' && c.resource.id === 'cloud-kit',
    )
    expect(candidate).toBeDefined()

    await service.run('import', { selections: [{ id: candidate!.id }] })

    // Stored in central repository as clean canonical portable format with Antigravity MCP extras preserved
    const overview = await service.run('overview', { checkDrift: false })
    const stored = overview.resources.find((r) => r.id === 'cloud-kit')!
    expect(stored.format).toBe('portable')
    expect(stored.sourceFormat).toBe('antigravity')
    expect(stored.files).toHaveProperty('plugin.json')
    expect(stored.files).toHaveProperty('mcp.json')
    expect(stored.files).toHaveProperty('hooks.json')
    expect(stored.files).toHaveProperty('rules/ts.md')
    expect(stored.files).toHaveProperty('scripts/stop.sh')

    const storedMcp = JSON.parse(
      Buffer.from(stored.files!['mcp.json'], 'base64').toString('utf8'),
    )
    expect(storedMcp.mcpServers.cloud.url).toBe('https://mcp.cloud.example/v1')
    expect(storedMcp.mcpServers.cloud.options.antigravity).toEqual({
      timeoutSeconds: 45,
      oauth: { clientId: 'agy-client' },
    })
    const storedMcpComponent = stored.components?.find(
      (item) => item.kind === 'mcp' && item.id === 'cloud',
    )
    expect(storedMcpComponent?.config?.options).toEqual({
      antigravity: {
        timeoutSeconds: 45,
        oauth: { clientId: 'agy-client' },
      },
    })

    // 2. Immediate re-scan shows status === 'same' (zero false conflict!)
    const scan2 = await service.run('scan', { targetIds: ['antigravity'] })
    const rescanned = scan2.candidates.find(
      (c) => c.resource.kind === 'plugin' && c.resource.id === 'cloud-kit',
    )
    expect(rescanned?.status).toBe('same')

    // 3. Preview sync back to Antigravity overwrites deterministically to apply canonical schema/hooks,
    // and once applied, subsequent preview-sync is a clean no-op
    const agyPlan = await service.run('preview-sync', {
      targetId: 'antigravity',
      kinds: ['plugin'],
    })
    expect(agyPlan.choices ?? []).toEqual([])
    if (agyPlan.changes.length) {
      await service.run('apply-sync', {
        targetId: 'antigravity',
        kinds: ['plugin'],
        revision: agyPlan.revision,
      })
      const agyAfter = await service.run('preview-sync', {
        targetId: 'antigravity',
        kinds: ['plugin'],
      })
      expect(agyAfter.changes).toEqual([])
    }

    // 3b. Re-syncing to a clean Antigravity directory preserves Antigravity-specific MCP options and stays aligned
    await rm(agyPlugin, { recursive: true, force: true })
    const agyFreshPlan = await service.run('preview-sync', {
      targetId: 'antigravity',
      kinds: ['plugin'],
    })
    await service.run('apply-sync', {
      targetId: 'antigravity',
      kinds: ['plugin'],
      revision: agyFreshPlan.revision,
    })
    const resyncedAgyMcp = JSON.parse(
      await readFile(join(agyPlugin, 'mcp_config.json'), 'utf8'),
    )
    expect(resyncedAgyMcp.mcpServers.cloud).toEqual({
      serverUrl: 'https://mcp.cloud.example/v1',
      timeoutSeconds: 45,
      oauth: { clientId: 'agy-client' },
    })
    const agyIdempotent = await service.run('preview-sync', {
      targetId: 'antigravity',
      kinds: ['plugin'],
    })
    expect(agyIdempotent.changes).toEqual([])
    expect(agyIdempotent.choices ?? []).toEqual([])

    // 4. Sync to Cursor delivers Skills + MCP + conditional .mdc rule + Cursor hooks cleanly
    const cursorScope = { targetId: 'cursor', kinds: ['plugin'] }
    const cursorPlan = await service.run('preview-sync', cursorScope)
    await service.run('apply-sync', {
      ...cursorScope,
      revision: cursorPlan.revision,
    })

    const cursorRule = await readFile(
      join(home, '.cursor/plugins/local/cloud-kit/rules/ts.mdc'),
      'utf8',
    )
    expect(cursorRule).toContain('globs: "**/*.ts"')
    expect(cursorRule).toContain('alwaysApply: false')
    const cursorHooks = JSON.parse(
      await readFile(
        join(home, '.cursor/plugins/local/cloud-kit/hooks/hooks.json'),
        'utf8',
      ),
    )
    expect(cursorHooks.hooks.stop[0].command).toBe(
      '${CURSOR_PLUGIN_ROOT}/scripts/stop.sh',
    )
  })

  it('only normalizes valid JSON / valid UTF-8 text and never masks malformed JSON syntax errors', () => {
    const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')

    const validCompact = semanticTreeFingerprint({
      files: { 'a.json': b64('{"b":2,"a":1}'), 'doc.md': b64('Hello\n') },
    })
    const validPretty = semanticTreeFingerprint({
      files: {
        'a.json': b64('{\n    "a": 1,\n    "b": 2\n}\n'),
        'doc.md': b64('Hello\r\n\r\n'),
      },
    })
    expect(validCompact).toBe(validPretty)

    // Malformed JSON MUST NOT match valid JSON or differently-formatted broken JSON
    const brokenA = semanticTreeFingerprint({
      files: { 'a.json': b64('{"a": 1,') },
    })
    const brokenB = semanticTreeFingerprint({
      files: { 'a.json': b64('{\n  "a": 1,\n') },
    })
    const validOne = semanticTreeFingerprint({
      files: { 'a.json': b64('{"a":1}') },
    })
    expect(brokenA).not.toBe(validOne)
    expect(brokenA).not.toBe(brokenB)
  })

  it('canonicalizes both Codex v1.1 (agent-plugins.org schema) and legacy .codex-plugin/plugin.json plugins cleanly', () => {
    const codexV11 = pluginFromFiles(
      {
        'plugin.json': encodeJson({
          $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
          name: 'codex-v11',
          version: '1.2.0',
          description: 'Codex v1.1 pack',
          extensions: {
            'com.openai': {
              hooks: './hooks/hooks.json',
            },
          },
        }),
        'skills/inspect/SKILL.md': b64(
          '---\nname: inspect\ndescription: Inspect code\n---\nInspect.\n',
        ),
        'mcp.json': encodeJson({
          $schema: 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json',
          mcpServers: {
            local: {
              type: 'stdio',
              command: 'node',
              args: ['${PLUGIN_ROOT}/scripts/server.cjs'],
            },
          },
        }),
        'scripts/server.cjs': b64('console.log("ok")\n'),
        'hooks/hooks.json': encodeJson({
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
        }),
        'scripts/guard.sh': b64('#!/bin/sh\necho "{}"\n'),
        'codex-agents/reviewer.toml': b64(
          [
            codexAgentManagedHeader('codex-v11'),
            'name = "reviewer"',
            'description = "Reviews PRs"',
            'model = "gpt-5.4"',
            'model_reasoning_effort = "high"',
            'developer_instructions = "Review carefully."',
            '',
            '[features]',
            'shell_tool = false',
          ].join('\n') + '\n',
        ),
      },
      { 'scripts/guard.sh': 0o755 },
      'codex',
      true,
    )!
    // readManifest classifies agent-plugins.org $schema as portable
    expect(codexV11.format).toBe('portable')

    const normalizedV11 = canonicalizeImportedPlugin(codexV11)
    expect(normalizedV11.format).toBe('portable')
    expect(normalizedV11.sourceFormat).toBe('codex')
    expect(normalizedV11.files).toHaveProperty('plugin.json')
    expect(normalizedV11.files).toHaveProperty('hooks.json')
    expect(normalizedV11.files).toHaveProperty('agents/reviewer.md')
    expect(normalizedV11.files).not.toHaveProperty('hooks/hooks.json')
    expect(normalizedV11.files).not.toHaveProperty('codex-agents/reviewer.toml')
    const manifestV11 = JSON.parse(
      Buffer.from(normalizedV11.files!['plugin.json'], 'base64').toString(
        'utf8',
      ),
    )
    expect(manifestV11.$schema).toBeUndefined()
    expect(manifestV11.extensions).toBeUndefined()

    const legacyCodex = pluginFromFiles(
      {
        '.codex-plugin/plugin.json': encodeJson({
          name: 'codex-legacy',
          version: '1.0.0',
          description: 'Legacy Codex pack',
        }),
        'skills/inspect/SKILL.md': b64(
          '---\nname: inspect\ndescription: Inspect code\n---\nInspect.\n',
        ),
        '.mcp.json': encodeJson({
          mcpServers: {
            docs: { url: 'https://example.com/mcp' },
          },
        }),
        'codex-agents/auditor.toml': b64(
          [
            codexAgentManagedHeader('codex-legacy'),
            'name = "auditor"',
            'description = "Audits code"',
            'developer_instructions = "Audit carefully."',
          ].join('\n') + '\n',
        ),
      },
      {},
      'codex',
      true,
    )!
    expect(legacyCodex.format).toBe('codex')

    const normalizedLegacy = canonicalizeImportedPlugin(legacyCodex)
    expect(normalizedLegacy.format).toBe('portable')
    expect(normalizedLegacy.sourceFormat).toBe('codex')
    expect(normalizedLegacy.files).toHaveProperty('plugin.json')
    expect(normalizedLegacy.files).toHaveProperty('mcp.json')
    expect(normalizedLegacy.files).toHaveProperty('agents/auditor.md')
    expect(normalizedLegacy.files).not.toHaveProperty(
      '.codex-plugin/plugin.json',
    )
    expect(normalizedLegacy.files).not.toHaveProperty(
      'codex-agents/auditor.toml',
    )
  })
})
