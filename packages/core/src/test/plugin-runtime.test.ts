import { piAdapter } from '@agentweave/adapters'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  BUILTIN_COMPILE_SPECS as specs,
  buildPluginProject,
  compileHooksForTarget,
  compilePlugin,
  compileSpecFromExternal,
  decodeBase64,
  encodeBase64,
  encodeJson,
  extractNativeHooksToStandard,
  readPluginSource,
  resolveTargetInstallPlan,
  serializePluginSource,
  type TargetCompileSpec,
} from '../index.js'

function source(matcher: string, files: Record<string, string> = {}) {
  return readPluginSource({
    files: {
      'plugin.json': encodeJson({ name: 'guard' }),
      'hooks.json': encodeJson({
        hooks: {
          PreToolUse: [{ matcher, hooks: [{ command: 'guard' }] }],
          PostToolUse: [
            { matcher, command: 'check', args: ['${PLUGIN_DATA}/db'] },
          ],
        },
      }),
      ...files,
    },
  })
}

function compile(target: TargetCompileSpec, matcher: string) {
  const result = compilePlugin(source(matcher), target)
  const path =
    target.hooksPath ??
    (['antigravity', 'portable'].includes(target.hooksFormat)
      ? 'hooks.json'
      : 'hooks/hooks.json')
  const doc = JSON.parse(decodeBase64(result.tree.files[path]))
  const hooks = doc.hooks ?? doc.guard
  return {
    pre: (hooks.PreToolUse ?? hooks.preToolUse)[0],
    post: (hooks.PostToolUse ?? hooks.postToolUse)[0],
    warnings: result.warnings,
  }
}

it.each([
  [specs.claude, 'Bash', 'Write', 'mcp__docs__get'],
  [specs.codex, 'Bash', 'apply_patch', 'mcp__docs__get'],
  [specs.cursor, 'Shell', 'StrReplace', 'MCP:get'],
  [specs.antigravity, 'run_command', 'edit_file', 'call_mcp_tool'],
] as const)(
  'expands tool aliases using $id mappings',
  (target, shell, file, mcp) => {
    const { pre, post, warnings } = compile(target, '@shell|@file|@mcp|Custom')
    expect(pre.matcher).toEqual(post.matcher)
    expect(pre.matcher).not.toContain('@')
    for (const tool of [shell, file, mcp, 'Custom']) {
      expect(tool).toMatch(new RegExp(`^(?:${pre.matcher})$`))
    }
    const expectedDataVar =
      target.id === 'claude' ? '${CLAUDE_PLUGIN_DATA}/db' : '${PLUGIN_DATA}/db'
    expect(JSON.stringify(post)).toContain(expectedDataVar)
    expect(warnings.some((w) => w.includes('PLUGIN_DATA'))).toBe(
      target.id === 'cursor',
    )
  },
)

it('widens mixed filters when the host has no web mapping', () => {
  const { pre, warnings } = compile(specs.codex, '@shell|@web')
  expect(pre).not.toHaveProperty('matcher')
  expect(warnings.join()).toContain('@web')
})

it('keeps author regex branches and does not mutate source across targets', () => {
  const regex = String.raw`Mail@host|A\|@shell|[a|@file|b]|(X|@mcp|Y)|Write`
  const input = source(regex + '|@shell')
  for (const target of [specs.claude, specs.antigravity]) {
    const { pre } = compile(target, regex)
    expect(pre.matcher).toEqual(regex)
    const result = compilePlugin(input, target)
    const doc = JSON.parse(
      decodeBase64(
        result.tree.files[
          target.id === 'claude' ? 'hooks/hooks.json' : 'hooks.json'
        ],
      ),
    )
    expect((doc.hooks ?? doc.guard).PreToolUse[0].matcher).toBe(
      regex + '|' + target.hookToolAliases!.shell,
    )
  }
  expect(
    decodeBase64(serializePluginSource(input).files['hooks.json']),
  ).toContain('|@shell')
})

it('widens the whole handler on missing aliases, including unmapped and portable targets', () => {
  for (const target of [
    specs.cursor,
    specs.claude,
    specs.antigravity,
    compileSpecFromExternal({
      id: 'extra',
      name: 'Extra',
      pluginSpec: { installDir: 'plugins', hooksFormat: 'codex' },
    }),
    { ...specs.codex, hooksFormat: 'portable' as const },
  ]) {
    const { pre, post, warnings } = compile(target, '@shell|Other|@unknown')
    for (const entry of [pre, post]) {
      if (target.id === 'antigravity') expect(entry.matcher).toBe('.*')
      else expect(entry).not.toHaveProperty('matcher')
    }
    expect(warnings.filter((w) => w.includes('tool_name'))).toEqual([
      expect.stringContaining(target.name + '：'),
    ])
    expect(warnings.join()).toContain('@unknown')
  }
})

it('does not report discarded matchers or data references after native overrides', () => {
  const result = compilePlugin(
    source('@unknown', {
      '.cursor/hooks/hooks.json': encodeJson({
        hooks: { stop: [{ command: 'test' }] },
      }),
    }),
    specs.cursor,
  )
  expect(result.warnings.join()).not.toMatch(/tool_name|PLUGIN_DATA/)
})

it('preserves MCP placeholders and warns once per target, including detached installs', async () => {
  const input = source('@shell', {
    'mcp.json': encodeJson({
      mcpServers: { test: { command: 'node', args: ['${PLUGIN_DATA}/db'] } },
    }),
  })
  const { warnings, tree } = compilePlugin(input, specs.cursor)
  expect(decodeBase64(tree.files['mcp.json'])).toContain('${PLUGIN_DATA}/db')
  expect(warnings.filter((w) => w.includes('PLUGIN_DATA'))).toHaveLength(1)
  const piWarnings: string[] = []
  const plan = await resolveTargetInstallPlan(
    'pi',
    input,
    undefined,
    piWarnings,
  )
  expect(JSON.stringify(plan.steps)).toContain('${PLUGIN_DATA}/db')
  expect(piWarnings.join()).toContain('→ Pi：')
  expect(piWarnings.join()).not.toContain('→ pi：')
  expect(piWarnings.join()).toContain('PLUGIN_DATA')
})

it('reverse-restores builtin platform hook tool matchers to canonical @aliases with lossless round-trip', () => {
  const cases: Array<{
    platform: 'claude' | 'codex' | 'cursor' | 'antigravity'
    rawMatcher: string
    expectedAlias: string
  }> = [
    {
      platform: 'claude',
      rawMatcher:
        'Bash|Write|Edit|MultiEdit|Read|mcp__.*|WebFetch|WebSearch|MyTool',
      expectedAlias: '@shell|@file|@read|@mcp|@web|MyTool',
    },
    {
      platform: 'codex',
      rawMatcher: 'Bash|apply_patch|Write|Edit|MultiEdit|Read|mcp__.*|MyTool',
      expectedAlias: '@shell|@file|@read|@mcp|MyTool',
    },
    {
      platform: 'cursor',
      rawMatcher:
        'Shell|Bash|Write|Edit|StrReplace|Delete|Read|MCP:.*|mcp__.*|MyTool',
      expectedAlias: '@shell|@file|@read|@mcp|MyTool',
    },
    {
      platform: 'antigravity',
      rawMatcher:
        'run_command|write_to_file|replace_file_content|multi_replace_file_content|edit_file|write_file|view_file|read_file|call_mcp_tool|mcp_.*|search_web|read_url_content|MyTool',
      expectedAlias: '@shell|@file|@read|@mcp|@web|MyTool',
    },
    // Partial / reordered / grouped / unknown-@ patterns stay untouched to preserve exact round-trip
    {
      platform: 'claude',
      rawMatcher: 'Write|Edit',
      expectedAlias: 'Write|Edit',
    },
    {
      platform: 'claude',
      rawMatcher: 'Edit|Write|MultiEdit',
      expectedAlias: 'Edit|Write|MultiEdit',
    },
    {
      platform: 'claude',
      rawMatcher: '(Bash)|Bash|@unknown',
      expectedAlias: '(Bash)|Bash|@unknown',
    },
    {
      platform: 'claude',
      rawMatcher: 'Mail@host|Bash',
      expectedAlias: 'Mail@host|@shell',
    },
  ]

  for (const { platform, rawMatcher, expectedAlias } of cases) {
    const doc =
      platform === 'cursor'
        ? {
            hooks: {
              preToolUse: [{ matcher: rawMatcher, command: 'guard' }],
              postToolUse: [{ matcher: rawMatcher, command: 'audit' }],
            },
          }
        : platform === 'antigravity'
          ? {
              kit: {
                enabled: true,
                PreToolUse: [
                  {
                    matcher: rawMatcher,
                    hooks: [{ type: 'command', command: 'guard' }],
                  },
                ],
                PostToolUse: [
                  {
                    matcher: rawMatcher,
                    hooks: [{ type: 'command', command: 'audit' }],
                  },
                ],
              },
            }
          : {
              hooks: {
                PreToolUse: [
                  {
                    matcher: rawMatcher,
                    hooks: [{ type: 'command', command: 'guard' }],
                  },
                ],
                PostToolUse: [
                  {
                    matcher: rawMatcher,
                    hooks: [{ type: 'command', command: 'audit' }],
                  },
                ],
              },
            }

    const extracted = extractNativeHooksToStandard(doc, platform)
    expect(extracted?.hooks.PreToolUse?.[0].matcher).toBe(expectedAlias)
    expect(extracted?.hooks.PostToolUse?.[0].matcher).toBe(expectedAlias)

    // Round-trip back to the original platform must reproduce the exact original matcher
    if (!rawMatcher.includes('@unknown')) {
      const roundTripWarnings: string[] = []
      const compiled = compileHooksForTarget(
        extracted!,
        specs[platform],
        'kit',
        roundTripWarnings,
      )
      const parsed = JSON.parse(compiled!.content)
      const hooks = parsed.hooks ?? parsed.kit
      const pre = (hooks.PreToolUse ?? hooks.preToolUse)[0]
      const post = (hooks.PostToolUse ?? hooks.postToolUse)[0]
      expect(pre.matcher).toBe(rawMatcher)
      expect(post.matcher).toBe(rawMatcher)
    }
  }
})

it('preserves SSE warnings on EmptyTargetPluginError skip, deduplicates Pi warnings with Pi casing, and warns on Pi ${PLUGIN_ROOT} MCP', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-warn-fixes-'))
  try {
    // 1. Pure SSE MCP plugin skipped on Codex/Antigravity/Pi must retain specific SSE reason
    const sseRepo = join(dir, 'sse-repo')
    await mkdir(join(sseRepo, 'agentweave'), { recursive: true })
    await writeFile(
      join(sseRepo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'sse-kit', version: '1.0.0' }),
    )
    await writeFile(
      join(sseRepo, 'agentweave/mcp.json'),
      JSON.stringify({
        mcpServers: {
          legacy: { url: 'https://example.com/sse', type: 'sse' },
        },
      }),
    )

    const sseManifest = await buildPluginProject({
      from: sseRepo,
      targets: ['claude', 'codex', 'antigravity', 'pi'],
    })
    const byTarget = new Map(sseManifest.targets.map((t) => [t.targetId, t]))

    expect(byTarget.get('claude')?.files).toBeGreaterThan(0)
    expect(byTarget.get('codex')?.files).toBe(0)
    expect(byTarget.get('codex')?.warnings.join('\n')).toMatch(/SSE/u)
    expect(byTarget.get('antigravity')?.files).toBe(0)
    expect(byTarget.get('antigravity')?.warnings.join('\n')).toMatch(/SSE/u)

    const piSseWarnings = byTarget.get('pi')?.warnings ?? []
    expect(byTarget.get('pi')?.files).toBe(0)
    expect(piSseWarnings.filter((w) => w.includes('SSE'))).toHaveLength(1)
    expect(piSseWarnings.join('\n')).toContain('→ Pi：')
    expect(piSseWarnings.join('\n')).not.toContain('→ pi：')

    // 2. Skill + SSE MCP on Pi deduplicates SSE warning (no double-call in resolveTargetInstallPlan)
    //    and Skill + ${PLUGIN_ROOT} stdio MCP emits a clear Pi global mcp.json reminder
    const piSource = readPluginSource({
      files: {
        'plugin.json': encodeJson({ name: 'pi-mcp-kit', version: '1.0.0' }),
        'skills/s/SKILL.md': encodeBase64('---\nname: s\n---\nHello\n'),
        'mcp.json': encodeJson({
          mcpServers: {
            legacy: { url: 'https://example.com/sse', type: 'sse' },
            local: {
              command: 'node',
              args: ['${PLUGIN_ROOT}/scripts/server.mjs'],
            },
          },
        }),
      },
    })
    const piWarnings: string[] = []
    const piPlan = await resolveTargetInstallPlan(
      'pi',
      piSource,
      undefined,
      piWarnings,
    )
    expect(piPlan.supported).toBe(true)
    expect(piWarnings.filter((w) => w.includes('SSE'))).toHaveLength(1)
    expect(
      piWarnings.filter(
        (w) => w.includes('${PLUGIN_ROOT}') && w.includes('mcp.json'),
      ),
    ).toHaveLength(1)
    expect(piWarnings.join('\n')).not.toContain('→ pi：')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('preserves imported Pi package metadata and shared scripts/ without false drift in planPlugins', async () => {
  const hashOf = (value: unknown): string => {
    const sort = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(sort)
      if (v && typeof v === 'object') {
        return Object.fromEntries(
          Object.keys(v as Record<string, unknown>)
            .sort()
            .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
        )
      }
      return v
    }
    return createHash('sha256')
      .update(JSON.stringify(sort(value)) ?? '')
      .digest('hex')
  }

  const skillMd = encodeBase64('---\nname: hello\n---\nHi\n')
  const helperJs = encodeBase64('export const x = 1\n')
  const extTs = encodeBase64('export default function () {}\n')
  const pkgJson = encodeBase64(
    JSON.stringify({
      name: 'imported-pi-pack',
      version: '2.3.4',
      description: 'Imported directly from Pi',
      pi: { skills: ['./skills'], extensions: ['./extensions'] },
    }),
  )

  const importedResource = {
    kind: 'plugin' as const,
    id: 'imported-pi-pack',
    name: 'imported-pi-pack',
    files: {
      'package.json': pkgJson,
      'skills/hello/SKILL.md': skillMd,
      'extensions/guard.ts': extTs,
      'scripts/helper.js': helperJs,
    },
    modes: { 'scripts/helper.js': 0o755 },
    components: [
      {
        kind: 'skill' as const,
        id: 'hello',
        name: 'hello',
        files: { 'SKILL.md': skillMd },
      },
    ],
  }

  const planPlugins = piAdapter.manage!.planPlugins as (
    ctx: unknown,
  ) => Promise<{
    changes: Array<Record<string, unknown>>
    operations: Array<Record<string, unknown>>
    aligned: Array<{ id: string }>
  }>

  // 1. Syncing an imported Pi package back to the same Pi installation produces 0 drift
  const noopPlan = await planPlugins({
    target: { root: '/tmp/pi-root' },
    snapshot: {
      entries: [
        {
          path: '/tmp/pi-root/local/imported-pi-pack',
          expected: 'state-1',
          managed: false,
          index: 0,
          provided: importedResource.components,
          resource: importedResource,
        },
      ],
      state: {
        settings: { packages: ['/tmp/pi-root/local/imported-pi-pack'] },
        settingsPath: '/tmp/pi-root/settings.json',
        expected: 'settings-1',
        packages: ['/tmp/pi-root/local/imported-pi-pack'],
      },
    },
    desired: new Map([[importedResource.id, importedResource]]),
    selective: true,
    warnings: [],
    helpers: {
      pathState: async () => null,
      fingerprint: hashOf,
      readPluginSource,
    },
  })
  expect(noopPlan.changes).toEqual([])
  expect(noopPlan.aligned.map((a) => a.id)).toEqual(['imported-pi-pack'])

  // 2. Syncing a portable plugin with scripts/ (no .pi/ overlay) preserves scripts/ and mode
  const portableWithScripts = {
    kind: 'plugin' as const,
    id: 'script-kit',
    name: 'script-kit',
    files: {
      'plugin.json': encodeJson({ name: 'script-kit', version: '1.0.0' }),
      'skills/hello/SKILL.md': skillMd,
      'scripts/helper.js': helperJs,
    },
    modes: { 'scripts/helper.js': 0o755 },
    components: [
      {
        kind: 'skill' as const,
        id: 'hello',
        name: 'hello',
        files: { 'SKILL.md': skillMd },
      },
    ],
  }
  const addPlan = await planPlugins({
    target: { root: '/tmp/pi-root' },
    snapshot: {
      entries: [],
      state: {
        settings: {},
        settingsPath: '/tmp/pi-root/settings.json',
        expected: null,
        packages: [],
      },
    },
    desired: new Map([[portableWithScripts.id, portableWithScripts]]),
    selective: true,
    warnings: [],
    helpers: {
      pathState: async () => null,
      fingerprint: hashOf,
      readPluginSource,
    },
  })
  const pkgOp = addPlan.operations.find(
    (op) =>
      typeof op.path === 'string' && op.path.includes('agentweave-packages'),
  ) as { files?: Record<string, string>; modes?: Record<string, number> }
  expect(pkgOp?.files?.['scripts/helper.js']).toBe(helperJs)
  expect(pkgOp?.modes?.['scripts/helper.js']).toBe(0o755)
})
