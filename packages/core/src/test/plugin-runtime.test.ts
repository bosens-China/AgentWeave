import { expect, it } from 'vitest'
import {
  BUILTIN_COMPILE_SPECS as specs,
  compilePlugin,
  compileSpecFromExternal,
  decodeBase64,
  encodeJson,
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
    expect(JSON.stringify(post)).toContain('${PLUGIN_DATA}/db')
    expect(warnings.some((w) => w.includes('PLUGIN_DATA'))).toBe(
      target.id === 'cursor' || target.id === 'claude',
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
  expect(decodeBase64(tree.files['.mcp.json'])).toContain('${PLUGIN_DATA}/db')
  expect(warnings.filter((w) => w.includes('PLUGIN_DATA'))).toHaveLength(1)
  const piWarnings: string[] = []
  const plan = await resolveTargetInstallPlan(
    'pi',
    input,
    undefined,
    piWarnings,
  )
  expect(JSON.stringify(plan.steps)).toContain('${PLUGIN_DATA}/db')
  expect(piWarnings.join()).toContain('PLUGIN_DATA')
})
