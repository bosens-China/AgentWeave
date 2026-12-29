import { encodeBase64 as b64, encodeJson } from '@agentweave/core'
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
import { pluginFromFiles } from '../central/plugin/plugin.js'
import { runCli } from '../cli-runner.js'
import { createService } from '../service/index.js'
import {
  detectGuiPathWarnings,
  detectVersionManagers,
  extractBareInterpreter,
} from '../service/inspect-path-diag.js'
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

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-inspect-diag-'))
  root = join(home, 'AgentWeave')
  await installFixtureAgents(
    home,
    'antigravity',
    'cursor',
    'codex',
    'claude',
    'pi',
  )
  await mkdir(join(home, '.gemini/config'), { recursive: true })
  await mkdir(join(home, '.cursor'), { recursive: true })
  await mkdir(join(home, '.codex'), { recursive: true })
  await mkdir(join(home, '.claude'), { recursive: true })
  await mkdir(join(home, '.pi/agent'), { recursive: true })
  service = createService({ home, root })
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

describe('A3: inspect global hooks read-only discovery', () => {
  it('discovers global hooks across Antigravity, Cursor, Codex (TOML + optional hooks.json), and Claude Code', async () => {
    // Antigravity: grouped format + disabled group
    await writeFile(
      join(home, '.gemini/config/hooks.json'),
      JSON.stringify(
        {
          ponytail: {
            enabled: true,
            PreInvocation: [
              {
                type: 'command',
                command: '/opt/homebrew/bin/node /hooks/ponytail-agy.js',
              },
            ],
            PreToolUse: [
              {
                matcher: 'run_command',
                hooks: [
                  {
                    type: 'command',
                    command: '/usr/bin/python3 /hooks/guard.py',
                    timeout: 15,
                  },
                ],
              },
            ],
          },
          disabled_kit: {
            enabled: false,
            SessionStart: [{ type: 'command', command: '/bin/echo off' }],
          },
        },
        null,
        2,
      ),
    )

    // Cursor: standard hooks.json
    await writeFile(
      join(home, '.cursor/hooks.json'),
      JSON.stringify(
        {
          version: 1,
          hooks: {
            sessionStart: [
              { command: '/opt/homebrew/bin/node /hooks/cursor-start.js' },
            ],
            beforeSubmitPrompt: [
              {
                command: '/opt/homebrew/bin/node /hooks/cursor-prompt.js',
                timeout: 5,
              },
            ],
          },
        },
        null,
        2,
      ),
    )

    // Codex: config.toml [[hooks.*]] + optional hooks.json
    await writeFile(
      join(home, '.codex/config.toml'),
      [
        '[[hooks.SessionStart]]',
        'command = "/opt/homebrew/bin/node"',
        'args = ["/hooks/codex-start.js"]',
        'timeout = 10',
        '',
        '[[hooks.PreToolUse]]',
        'matcher = "Bash"',
        'command = ["/usr/bin/python3", "/hooks/codex-guard.py"]',
        '',
      ].join('\n'),
    )
    await writeFile(
      join(home, '.codex/hooks.json'),
      JSON.stringify(
        {
          hooks: {
            Stop: [
              {
                hooks: [
                  {
                    type: 'command',
                    command: '/opt/homebrew/bin/node /hooks/codex-stop.js',
                  },
                ],
              },
            ],
          },
        },
        null,
        2,
      ),
    )

    // Claude Code: settings.json hooks object (nested command + prompt hook)
    await writeFile(
      join(home, '.claude/settings.json'),
      JSON.stringify(
        {
          hooks: {
            SessionStart: [
              {
                hooks: [
                  {
                    type: 'command',
                    command: '/opt/homebrew/bin/node /hooks/claude-start.js',
                    timeout: 12,
                  },
                ],
              },
            ],
            PostToolUse: [
              {
                matcher: 'Write|Edit',
                hooks: [{ type: 'prompt', prompt: 'Review changes' }],
              },
            ],
          },
        },
        null,
        2,
      ),
    )

    const slim = JSON.parse(await cli(['inspect', '--json']))
    expect(slim.hooks).toHaveLength(5)

    const agy = slim.hooks.find(
      (h: { targetId: string }) => h.targetId === 'antigravity',
    )
    expect(agy).toMatchObject({
      targetId: 'antigravity',
      exists: true,
      format: 'json',
      events: ['PreInvocation', 'PreToolUse', 'SessionStart'],
      commandCount: 3,
    })
    expect(agy.rawContent).toBeUndefined()
    expect(agy.lineCount).toBeGreaterThan(5)
    expect(agy.commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: 'PreInvocation',
          group: 'ponytail',
          command: '/opt/homebrew/bin/node /hooks/ponytail-agy.js',
        }),
        expect.objectContaining({
          event: 'PreToolUse',
          group: 'ponytail',
          matcher: 'run_command',
          timeout: 15,
        }),
        expect.objectContaining({
          event: 'SessionStart',
          group: 'disabled_kit',
          disabled: true,
        }),
      ]),
    )

    const cursor = slim.hooks.find(
      (h: { targetId: string }) => h.targetId === 'cursor',
    )
    expect(cursor).toMatchObject({
      targetId: 'cursor',
      exists: true,
      events: ['sessionStart', 'beforeSubmitPrompt'],
      commandCount: 2,
    })

    const codexToml = slim.hooks.find(
      (h: { targetId: string; format: string }) =>
        h.targetId === 'codex' && h.format === 'toml',
    )
    expect(codexToml).toMatchObject({
      targetId: 'codex',
      exists: true,
      format: 'toml',
      events: ['SessionStart', 'PreToolUse'],
      commandCount: 2,
    })
    expect(codexToml.commands).toEqual([
      {
        event: 'SessionStart',
        command: '/opt/homebrew/bin/node',
        args: ['/hooks/codex-start.js'],
        timeout: 10,
      },
      {
        event: 'PreToolUse',
        command: '/usr/bin/python3',
        args: ['/hooks/codex-guard.py'],
        matcher: 'Bash',
      },
    ])

    const codexJson = slim.hooks.find(
      (h: { targetId: string; format: string }) =>
        h.targetId === 'codex' && h.format === 'json',
    )
    expect(codexJson).toMatchObject({
      targetId: 'codex',
      exists: true,
      format: 'json',
      events: ['Stop'],
      commandCount: 1,
    })

    const claude = slim.hooks.find(
      (h: { targetId: string }) => h.targetId === 'claude',
    )
    expect(claude).toMatchObject({
      targetId: 'claude',
      exists: true,
      events: ['SessionStart', 'PostToolUse'],
      commandCount: 2,
    })
    expect(claude.commands[1]).toMatchObject({
      event: 'PostToolUse',
      matcher: 'Write|Edit',
      command: '[prompt]',
    })

    // --raw includes full rawContent
    const raw = JSON.parse(await cli(['inspect', '--json', '--raw']))
    const rawCursor = raw.hooks.find(
      (h: { targetId: string }) => h.targetId === 'cursor',
    )
    expect(rawCursor.rawContent).toContain('cursor-start.js')

    // Text output shows concise hook summaries
    const textOut = await cli(['inspect'])
    expect(textOut).toContain('Hooks  antigravity')
    expect(textOut).toContain('Hooks  cursor')
    expect(textOut).toContain('Hooks  codex')
    expect(textOut).toContain('Hooks  claude')
  })

  it('handles missing hook files cleanly, supports flat Antigravity hooks.json, and omits absent optional codex hooks.json', async () => {
    await writeFile(
      join(home, '.gemini/config/hooks.json'),
      JSON.stringify({
        hooks: {
          SessionStart: [{ command: '/bin/echo hello' }],
        },
      }),
    )

    const res = JSON.parse(await cli(['inspect', '--json']))
    // Only 4 entries (codex hooks.json is omitted when absent)
    expect(res.hooks).toHaveLength(4)
    expect(
      res.hooks.find((h: { targetId: string }) => h.targetId === 'antigravity'),
    ).toMatchObject({
      exists: true,
      events: ['SessionStart'],
      commandCount: 1,
    })
    for (const id of ['cursor', 'codex', 'claude']) {
      expect(
        res.hooks.find((h: { targetId: string }) => h.targetId === id),
      ).toMatchObject({
        targetId: id,
        exists: false,
        events: [],
        commandCount: 0,
        commands: [],
      })
    }
    // Strictly read-only: did not create missing hook files
    await expect(readFile(join(home, '.cursor/hooks.json'))).rejects.toThrow()
    await expect(readFile(join(home, '.codex/config.toml'))).rejects.toThrow()
  })

  it('fails gracefully on malformed JSON/TOML and broken symlinks without modifying files', async () => {
    const brokenJson = '{ "hooks": [invalid'
    const brokenToml = '[[hooks.SessionStart]\ncommand = '
    const cursorPath = join(home, '.cursor/hooks.json')
    const codexPath = join(home, '.codex/config.toml')
    const claudePath = join(home, '.claude/settings.json')
    await writeFile(cursorPath, brokenJson)
    await writeFile(codexPath, brokenToml)
    await writeFile(claudePath, JSON.stringify({ hooks: 'not-an-object' }))

    if (process.platform !== 'win32') {
      const agyPath = join(home, '.gemini/config/hooks.json')
      await symlink(agyPath, agyPath)
    }

    const res = JSON.parse(await cli(['inspect', '--json']))
    const cursorHook = res.hooks.find(
      (h: { targetId: string }) => h.targetId === 'cursor',
    )
    const codexHook = res.hooks.find(
      (h: { targetId: string; format: string }) =>
        h.targetId === 'codex' && h.format === 'toml',
    )
    const claudeHook = res.hooks.find(
      (h: { targetId: string }) => h.targetId === 'claude',
    )
    expect(cursorHook.exists).toBe(true)
    expect(cursorHook.error).toBeTruthy()
    expect(codexHook.exists).toBe(true)
    expect(codexHook.error).toContain('TOML')
    expect(claudeHook.exists).toBe(true)
    expect(claudeHook.error).toContain('hooks')

    expect(
      res.warnings.some((w: string) => w.includes('Cursor 的全局 Hooks 配置')),
    ).toBe(true)
    expect(
      res.warnings.some((w: string) => w.includes('Codex 的全局 Hooks 配置')),
    ).toBe(true)
    expect(
      res.warnings.some((w: string) =>
        w.includes('Claude Code 的全局 Hooks 配置'),
      ),
    ).toBe(true)

    if (process.platform !== 'win32') {
      const agyHook = res.hooks.find(
        (h: { targetId: string }) => h.targetId === 'antigravity',
      )
      expect(agyHook.exists).toBe(true)
      expect(agyHook.error).toBeTruthy()
    }

    // Text output surfaces Hooks异常
    const textOut = await cli(['inspect'])
    expect(textOut).toContain('Hooks异常  cursor')

    // Strictly read-only: malformed files are byte-for-byte untouched
    expect(await readFile(cursorPath, 'utf8')).toBe(brokenJson)
    expect(await readFile(codexPath, 'utf8')).toBe(brokenToml)
  })

  it('reports a clear diagnostic error when Antigravity hooks.json puts event keys directly at the top level', async () => {
    await writeFile(
      join(home, '.gemini/config/hooks.json'),
      JSON.stringify(
        {
          PreInvocation: [
            {
              type: 'command',
              command: '/opt/homebrew/bin/node /hooks/run.js',
            },
          ],
          SessionStart: [
            {
              type: 'command',
              command: '/opt/homebrew/bin/node /hooks/init.js',
            },
          ],
        },
        null,
        2,
      ),
    )

    const res = JSON.parse(await cli(['inspect', '--json']))
    const agy = res.hooks.find(
      (h: { targetId: string }) => h.targetId === 'antigravity',
    )
    expect(agy).toMatchObject({
      targetId: 'antigravity',
      exists: true,
      commandCount: 0,
      events: [],
    })
    expect(agy.error).toContain('PreInvocation')
    expect(agy.error).toContain('<groupName>')
    expect(
      res.warnings.some(
        (w: string) =>
          w.includes('Antigravity 的全局 Hooks 配置') &&
          w.includes('<groupName>'),
      ),
    ).toBe(true)
  })
})

describe('A4: cross-platform plugin capability gaps and GUI desktop PATH diagnostics', () => {
  it('detects cross-platform plugin capability gaps including custom .codex-plugin/plugin.json hook paths', async () => {
    // 1. Codex: skills + custom hook path in .codex-plugin/plugin.json
    const codexCache = join(home, '.codex/plugins/cache/local/ponytail/1.0.0')
    await mkdir(join(codexCache, '.codex-plugin'), { recursive: true })
    await mkdir(join(codexCache, 'hooks'), { recursive: true })
    await mkdir(join(codexCache, 'skills/ponytail'), { recursive: true })
    await writeFile(
      join(codexCache, '.codex-plugin/plugin.json'),
      JSON.stringify({
        name: 'ponytail',
        version: '1.0.0',
        hooks: './hooks/claude-codex-hooks.json',
      }),
    )
    await writeFile(
      join(codexCache, 'hooks/claude-codex-hooks.json'),
      JSON.stringify({
        hooks: {
          SessionStart: [
            { hooks: [{ type: 'command', command: '/bin/echo ok' }] },
          ],
        },
      }),
    )
    await writeFile(
      join(codexCache, 'skills/ponytail/SKILL.md'),
      '---\nname: ponytail\ndescription: Ponytail skill\n---\nBody\n',
    )
    await writeFile(
      join(home, '.codex/config.toml'),
      '[plugins."ponytail@local"]\nenabled = true\n',
    )

    // 2. Pi: skills + pi-extension
    const piPkg = join(home, '.pi/agent/agentweave-packages/ponytail')
    await mkdir(join(piPkg, 'extensions'), { recursive: true })
    await mkdir(join(piPkg, 'skills/ponytail'), { recursive: true })
    await writeFile(
      join(piPkg, 'package.json'),
      JSON.stringify({
        name: 'ponytail',
        pi: {
          skills: ['./skills'],
          extensions: ['./extensions/ponytail.ts'],
        },
      }),
    )
    await writeFile(
      join(piPkg, 'extensions/ponytail.ts'),
      'export default {}\n',
    )
    await writeFile(
      join(piPkg, 'skills/ponytail/SKILL.md'),
      '---\nname: ponytail\ndescription: Ponytail skill\n---\nBody\n',
    )
    await writeFile(
      join(home, '.pi/agent/settings.json'),
      JSON.stringify({ packages: [piPkg] }),
    )

    // 3. Cursor: skills + rules/*.mdc
    const cursorDir = join(home, '.cursor/plugins/local/ponytail')
    await mkdir(join(cursorDir, '.cursor-plugin'), { recursive: true })
    await mkdir(join(cursorDir, 'rules'), { recursive: true })
    await mkdir(join(cursorDir, 'skills/ponytail'), { recursive: true })
    await writeFile(
      join(cursorDir, '.cursor-plugin/plugin.json'),
      JSON.stringify({ name: 'ponytail', version: '1.0.0' }),
    )
    await writeFile(
      join(cursorDir, 'rules/ponytail.mdc'),
      '---\nalwaysApply: true\n---\nPonytail rule\n',
    )
    await writeFile(
      join(cursorDir, 'skills/ponytail/SKILL.md'),
      '---\nname: ponytail\ndescription: Ponytail skill\n---\nBody\n',
    )

    // 4. Antigravity: skills only
    const agyDir = join(home, '.gemini/config/plugins/ponytail')
    await mkdir(join(agyDir, 'skills/ponytail'), { recursive: true })
    await writeFile(
      join(agyDir, 'plugin.json'),
      JSON.stringify({ name: 'ponytail', version: '1.0.0' }),
    )
    await writeFile(
      join(agyDir, 'skills/ponytail/SKILL.md'),
      '---\nname: ponytail\ndescription: Ponytail skill\n---\nBody\n',
    )

    const inspected = JSON.parse(await cli(['inspect', '--json']))
    expect(inspected.capabilityGaps).toHaveLength(1)
    const gap = inspected.capabilityGaps[0]
    expect(gap.pluginId).toBe('ponytail')
    expect(gap.allCapabilities).toEqual([
      'skills',
      'hooks',
      'rules',
      'pi-extension',
    ])

    const byTarget = Object.fromEntries(
      gap.targets.map((t: { targetId: string }) => [t.targetId, t]),
    )
    expect(byTarget.codex).toMatchObject({
      installed: true,
      capabilities: ['skills', 'hooks'],
      hookPaths: ['hooks/claude-codex-hooks.json'],
      missingCapabilities: ['rules', 'pi-extension'],
    })
    expect(byTarget.pi).toMatchObject({
      installed: true,
      capabilities: ['skills', 'pi-extension'],
      missingCapabilities: ['hooks', 'rules'],
    })
    expect(byTarget.cursor).toMatchObject({
      installed: true,
      capabilities: ['skills', 'rules'],
      missingCapabilities: ['hooks', 'pi-extension'],
    })
    expect(byTarget.antigravity).toMatchObject({
      installed: true,
      capabilities: ['skills'],
      missingCapabilities: ['hooks', 'rules', 'pi-extension'],
    })
    expect(
      inspected.warnings.some(
        (w: string) =>
          w.includes('ponytail') && w.includes('hooks/claude-codex-hooks.json'),
      ),
    ).toBe(true)
  })

  it('reports central-store capability gaps across detected targets and respects sync policy exclusions', async () => {
    const portableWithHooks = pluginFromFiles(
      {
        'plugin.json': encodeJson({
          $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
          name: 'guard-kit',
        }),
        'skills/guard/SKILL.md': b64(
          '---\nname: guard\ndescription: Guard skill\n---\nBody\n',
        ),
        'hooks.json': encodeJson({
          hooks: {
            SessionStart: [{ command: '/opt/homebrew/bin/node hook.js' }],
          },
        }),
      },
      {},
      'portable',
      true,
    )!
    await service.run('save-resource', { resource: portableWithHooks })

    const beforePolicy = JSON.parse(
      await cli(['inspect', 'codex', 'pi', '--json']),
    )
    expect(beforePolicy.capabilityGaps).toHaveLength(1)
    expect(beforePolicy.capabilityGaps[0].pluginId).toBe('guard-kit')
    const piEntry = beforePolicy.capabilityGaps[0].targets.find(
      (t: { targetId: string }) => t.targetId === 'pi',
    )
    expect(piEntry).toMatchObject({
      targetId: 'pi',
      installed: false,
      capabilities: ['skills'],
      missingCapabilities: ['hooks'],
    })

    // Excluding guard-kit from Pi clears the codex-vs-pi gap
    await service.run('update-sync-policy', {
      action: 'exclude-add',
      targetId: 'pi',
      entries: ['plugin:guard-kit'],
    })
    const afterPolicy = JSON.parse(
      await cli(['inspect', 'codex', 'pi', '--json']),
    )
    expect(afterPolicy.capabilityGaps).toEqual([])
  })

  it('does not emit capability gaps when plugins have symmetric capabilities across targets', async () => {
    for (const [dir, manifestPath] of [
      [
        join(home, '.cursor/plugins/local/simple-kit'),
        '.cursor-plugin/plugin.json',
      ],
      [join(home, '.gemini/config/plugins/simple-kit'), 'plugin.json'],
    ] as const) {
      await mkdir(join(dir, 'skills/hello'), { recursive: true })
      if (manifestPath.includes('/')) {
        await mkdir(join(dir, '.cursor-plugin'), { recursive: true })
      }
      await writeFile(
        join(dir, manifestPath),
        JSON.stringify({ name: 'simple-kit', version: '1.0.0' }),
      )
      await writeFile(
        join(dir, 'skills/hello/SKILL.md'),
        '---\nname: hello\ndescription: Hello\n---\nBody\n',
      )
    }

    const inspected = JSON.parse(
      await cli(['inspect', 'cursor', 'antigravity', '--json']),
    )
    expect(inspected.capabilityGaps).toEqual([])
  })

  it('treats active degraded plugin rule blocks as rules on Codex and Pi so symmetric rule plugins emit no false gap', async () => {
    // Codex: skills only in plugin dir + active degraded rule block in ~/.codex/AGENTS.md
    const codexDir = join(home, '.codex/plugins/cache/local/loci/1.0.0')
    await mkdir(join(codexDir, '.codex-plugin'), { recursive: true })
    await mkdir(join(codexDir, 'skills/use-loci'), { recursive: true })
    await writeFile(
      join(codexDir, '.codex-plugin/plugin.json'),
      JSON.stringify({ name: 'loci', version: '1.0.0' }),
    )
    await writeFile(
      join(codexDir, 'skills/use-loci/SKILL.md'),
      '---\nname: use-loci\ndescription: Loci\n---\nBody\n',
    )
    await writeFile(
      join(home, '.codex/config.toml'),
      '[plugins."loci@local"]\nenabled = true\n',
    )
    await writeFile(
      join(home, '.codex/AGENTS.md'),
      '<!-- agentweave:loci:start -->\nUse loci.\n<!-- agentweave:loci:end -->\n',
    )

    // Pi: skills only in package + active degraded rule block in ~/.pi/agent/AGENTS.md
    const piDir = join(home, '.pi/agent/agentweave-packages/loci')
    await mkdir(join(piDir, 'skills/use-loci'), { recursive: true })
    await writeFile(
      join(piDir, 'package.json'),
      JSON.stringify({ name: 'loci', pi: { skills: ['./skills'] } }),
    )
    await writeFile(
      join(piDir, 'skills/use-loci/SKILL.md'),
      '---\nname: use-loci\ndescription: Loci\n---\nBody\n',
    )
    await writeFile(
      join(home, '.pi/agent/settings.json'),
      JSON.stringify({ packages: [piDir] }),
    )
    await writeFile(
      join(home, '.pi/agent/AGENTS.md'),
      '<!-- agentweave:loci:start -->\nUse loci.\n<!-- agentweave:loci:end -->\n',
    )

    // Cursor: skills + rules/loci.mdc
    const cursorDir = join(home, '.cursor/plugins/local/loci')
    await mkdir(join(cursorDir, '.cursor-plugin'), { recursive: true })
    await mkdir(join(cursorDir, 'rules'), { recursive: true })
    await mkdir(join(cursorDir, 'skills/use-loci'), { recursive: true })
    await writeFile(
      join(cursorDir, '.cursor-plugin/plugin.json'),
      JSON.stringify({ name: 'loci', version: '1.0.0' }),
    )
    await writeFile(
      join(cursorDir, 'rules/loci.mdc'),
      '---\nalwaysApply: true\n---\nUse loci.\n',
    )
    await writeFile(
      join(cursorDir, 'skills/use-loci/SKILL.md'),
      '---\nname: use-loci\ndescription: Loci\n---\nBody\n',
    )

    // Antigravity: skills + rules/loci.md
    const agyDir = join(home, '.gemini/config/plugins/loci')
    await mkdir(join(agyDir, 'rules'), { recursive: true })
    await mkdir(join(agyDir, 'skills/use-loci'), { recursive: true })
    await writeFile(
      join(agyDir, 'plugin.json'),
      JSON.stringify({ name: 'loci', version: '1.0.0' }),
    )
    await writeFile(
      join(agyDir, 'rules/loci.md'),
      '---\ntrigger: always_on\n---\nUse loci.\n',
    )
    await writeFile(
      join(agyDir, 'skills/use-loci/SKILL.md'),
      '---\nname: use-loci\ndescription: Loci\n---\nBody\n',
    )

    const full = JSON.parse(await cli(['inspect', '--json']))
    expect(full.capabilityGaps).toEqual([])

    const pluginOnly = JSON.parse(
      await cli(['inspect', '--kind', 'plugin', '--json']),
    )
    expect(pluginOnly.capabilityGaps).toEqual([])
  })

  it('filters multi-platform bundle capabilities per target and matches active Cursor/Antigravity global hooks', async () => {
    const multiPlatformFiles = async (dir: string) => {
      await mkdir(join(dir, 'skills/ponytail'), { recursive: true })
      await mkdir(join(dir, 'hooks'), { recursive: true })
      await mkdir(join(dir, 'commands'), { recursive: true })
      await mkdir(join(dir, 'pi-extension'), { recursive: true })
      await writeFile(
        join(dir, 'skills/ponytail/SKILL.md'),
        '---\nname: ponytail\ndescription: Ponytail\n---\nBody\n',
      )
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name: '@org/ponytail',
          version: '5.4.0',
          pi: { extensions: ['./pi-extension/index.js'], skills: ['./skills'] },
        }),
      )
      await writeFile(join(dir, 'pi-extension/index.js'), 'export default {}\n')
      await writeFile(join(dir, 'commands/ponytail.toml'), 'prompt = "hi"\n')
      await writeFile(
        join(dir, 'hooks/claude-codex-hooks.json'),
        JSON.stringify({
          hooks: {
            SessionStart: [
              { hooks: [{ type: 'command', command: '/bin/echo codex' }] },
            ],
          },
        }),
      )
      for (const sibling of [
        'copilot-hooks.json',
        'cursor-hooks.json',
        'qoder-hooks.json',
      ]) {
        await writeFile(
          join(dir, 'hooks', sibling),
          JSON.stringify({
            hooks: {
              SessionStart: [{ command: `/bin/echo ${sibling}` }],
            },
          }),
        )
      }
    }

    // Codex cache with full multi-platform repo
    const codexDir = join(home, '.codex/plugins/cache/local/ponytail/5.4.0')
    await mkdir(join(codexDir, '.codex-plugin'), { recursive: true })
    await writeFile(
      join(codexDir, '.codex-plugin/plugin.json'),
      JSON.stringify({
        name: 'ponytail',
        version: '5.4.0',
        hooks: './hooks/claude-codex-hooks.json',
      }),
    )
    await multiPlatformFiles(codexDir)
    await writeFile(
      join(home, '.codex/config.toml'),
      '[plugins."ponytail@local"]\nenabled = true\n',
    )

    // Pi package (identical multi-platform files, so scan merges readers: ['codex', 'pi'])
    const piDir = join(home, '.pi/agent/agentweave-packages/ponytail')
    await multiPlatformFiles(piDir)
    await writeFile(
      join(home, '.pi/agent/settings.json'),
      JSON.stringify({ packages: [piDir] }),
    )

    // Cursor plugin without plugin hooks, but ~/.cursor/hooks.json has active ponytail hook
    const cursorDir = join(home, '.cursor/plugins/local/ponytail')
    await mkdir(join(cursorDir, '.cursor-plugin'), { recursive: true })
    await writeFile(
      join(cursorDir, '.cursor-plugin/plugin.json'),
      JSON.stringify({ name: 'ponytail', version: '5.4.0' }),
    )
    await multiPlatformFiles(cursorDir)
    await writeFile(
      join(home, '.cursor/hooks.json'),
      JSON.stringify({
        version: 1,
        hooks: {
          sessionStart: [
            {
              command:
                '/opt/homebrew/bin/node "/Users/dev/AgentWeave/store/plugins/ponytail/hooks/ponytail-mode-tracker.js"',
            },
          ],
        },
      }),
    )

    // Also install an unrelated `agentweave` plugin across Cursor + Codex to ensure
    // ancestor path `AgentWeave/store/plugins/ponytail/...` does NOT falsely match `agentweave`.
    const awCodexDir = join(home, '.codex/plugins/cache/local/agentweave/1.0.0')
    await mkdir(join(awCodexDir, '.codex-plugin'), { recursive: true })
    await mkdir(join(awCodexDir, 'skills/aw-cli'), { recursive: true })
    await writeFile(
      join(awCodexDir, '.codex-plugin/plugin.json'),
      JSON.stringify({ name: 'agentweave', version: '1.0.0' }),
    )
    await writeFile(
      join(awCodexDir, 'skills/aw-cli/SKILL.md'),
      '---\nname: aw-cli\ndescription: CLI\n---\nBody\n',
    )
    await writeFile(
      join(home, '.codex/config.toml'),
      '[plugins."ponytail@local"]\nenabled = true\n[plugins."agentweave@local"]\nenabled = true\n',
    )
    const awCursorDir = join(home, '.cursor/plugins/local/agentweave')
    await mkdir(join(awCursorDir, '.cursor-plugin'), { recursive: true })
    await mkdir(join(awCursorDir, 'skills/aw-cli'), { recursive: true })
    await writeFile(
      join(awCursorDir, '.cursor-plugin/plugin.json'),
      JSON.stringify({ name: 'agentweave', version: '1.0.0' }),
    )
    await writeFile(
      join(awCursorDir, 'skills/aw-cli/SKILL.md'),
      '---\nname: aw-cli\ndescription: CLI\n---\nBody\n',
    )

    // Antigravity plugin without plugin hooks, and ~/.gemini/config/hooks.json has active ponytail group
    const agyDir = join(home, '.gemini/config/plugins/ponytail')
    await mkdir(agyDir, { recursive: true })
    await writeFile(
      join(agyDir, 'plugin.json'),
      JSON.stringify({ name: 'ponytail', version: '5.4.0' }),
    )
    await multiPlatformFiles(agyDir)
    await writeFile(
      join(home, '.gemini/config/hooks.json'),
      JSON.stringify({
        ponytail: {
          enabled: true,
          PreInvocation: [
            {
              type: 'command',
              command: '/opt/homebrew/bin/node /bin/ponytail-agy-hook.cjs',
            },
          ],
        },
      }),
    )

    const inspected = JSON.parse(await cli(['inspect', '--json']))
    expect(inspected.capabilityGaps).toHaveLength(1)
    const gap = inspected.capabilityGaps[0]
    expect(gap.allCapabilities).toEqual(['skills', 'hooks', 'pi-extension'])

    const byTarget = Object.fromEntries(
      gap.targets.map((t: { targetId: string }) => [t.targetId, t]),
    )
    expect(byTarget.codex).toMatchObject({
      capabilities: ['skills', 'hooks'],
      hookPaths: ['hooks/claude-codex-hooks.json'],
      missingCapabilities: ['pi-extension'],
    })
    expect(byTarget.pi).toMatchObject({
      capabilities: ['skills', 'pi-extension'],
      missingCapabilities: ['hooks'],
    })
    expect(byTarget.pi.hookPaths).toBeUndefined()
    expect(byTarget.cursor).toMatchObject({
      capabilities: ['skills', 'hooks'],
      missingCapabilities: ['pi-extension'],
    })
    expect(byTarget.antigravity).toMatchObject({
      capabilities: ['skills', 'hooks'],
      missingCapabilities: ['pi-extension'],
    })
  })

  it('normalizes leading v prefix when printing skill version in inspect text output', async () => {
    const skillDir = join(home, '.agents/skills/skillshare')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: skillshare\ndescription: Skillshare\nversion: v0.31.0\n---\nBody\n',
    )

    const textOut = await cli(['inspect', '--kind', 'skill'])
    expect(textOut).toContain('v0.31.0')
    expect(textOut).not.toContain('vv0.31.0')
  })

  it('detects version managers and bare interpreter commands accurately in unit helpers', () => {
    expect(
      detectVersionManagers({
        PATH: '/Users/u/Library/Caches/fnm_multishells/1234/bin:/usr/bin',
        PYENV_ROOT: '/Users/u/.pyenv',
      }),
    ).toEqual(expect.arrayContaining(['fnm', 'pyenv']))
    expect(
      detectVersionManagers({
        PATH: '/Users/u/.volta/bin:/Users/u/.asdf/shims:/Users/u/.local/share/mise/shims',
        NVM_DIR: '/Users/u/.nvm',
      }),
    ).toEqual(expect.arrayContaining(['nvm', 'volta', 'asdf', 'mise']))
    expect(
      detectVersionManagers({ PATH: '/usr/local/bin:/usr/bin:/bin' }),
    ).toEqual([])

    expect(extractBareInterpreter('node /path/to/hook.js')).toBe('node')
    expect(extractBareInterpreter('npx -y @org/mcp-server')).toBe('npx')
    expect(extractBareInterpreter('FOO=1 python3 script.py')).toBe('python3')
    expect(extractBareInterpreter('env python script.py')).toBe('python')
    expect(extractBareInterpreter('/opt/homebrew/bin/node hook.js')).toBeNull()
    expect(extractBareInterpreter('/usr/bin/python3 hook.py')).toBeNull()
    expect(extractBareInterpreter('uvx mcp-server')).toBeNull()

    // Clean env produces no warning even with bare node
    expect(
      detectGuiPathWarnings({
        candidates: [
          {
            id: '1',
            targetId: 'cursor',
            readers: ['cursor'],
            resource: {
              kind: 'mcp',
              id: 'demo',
              name: 'demo',
              config: { command: 'npx', args: ['-y', 'demo'] },
            },
          },
        ],
        hooks: [],
        env: { PATH: '/usr/local/bin:/usr/bin' },
      }),
    ).toEqual([])
  })

  it('emits a single deduplicated GUI desktop PATH warning via inspect --json when bare interpreters are used under a version manager', async () => {
    await writeFile(
      join(home, '.cursor/mcp.json'),
      JSON.stringify({
        mcpServers: {
          bare_node_mcp: { command: 'npx', args: ['-y', '@example/mcp'] },
          abs_node_mcp: {
            command: '/opt/homebrew/bin/node',
            args: ['/abs/server.js'],
          },
        },
      }),
    )
    await writeFile(
      join(home, '.gemini/config/hooks.json'),
      JSON.stringify({
        demo: {
          enabled: true,
          PreInvocation: [
            { type: 'command', command: 'python3 /hooks/run.py' },
          ],
        },
      }),
    )

    const prevFnm = process.env.FNM_DIR
    try {
      process.env.FNM_DIR = '/Users/dev/.local/share/fnm'
      const inspected = JSON.parse(await cli(['inspect', '--json']))
      const pathWarnings = inspected.warnings.filter((w: string) =>
        w.includes('桌面端 PATH 体检'),
      )
      expect(pathWarnings).toHaveLength(1)
      expect(pathWarnings[0]).toContain('fnm')
      expect(pathWarnings[0]).toContain('npx')
      expect(pathWarnings[0]).toContain('python3')
      expect(pathWarnings[0]).toContain('bare_node_mcp')
      expect(pathWarnings[0]).not.toContain('abs_node_mcp')
      expect(pathWarnings[0]).toContain('Antigravity PreInvocation')
      expect(pathWarnings[0]).toContain('绝对路径')
    } finally {
      if (prevFnm === undefined) delete process.env.FNM_DIR
      else process.env.FNM_DIR = prevFnm
    }
  })
})
