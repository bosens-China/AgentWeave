import { buildPluginProject } from '@agentweave/core'
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runInstallerCli } from '../index.js'
import { executeNativeCliStep } from '../native-install.js'
import { makeTempDir, createAndBuildPluginRepo } from './installer-fixture.js'

describe('@agentweave/install standalone build-artifact installer', () => {
  it('rejects tampered or partially mixed build artifacts during dry-run and real install via SHA-256 integrity check', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    await createAndBuildPluginRepo(repo)

    // Corrupt a file inside the built cursor directory after agentweave-build.json was written
    await writeFile(
      join(repo, 'cursor/demo-kit/skills/review/SKILL.md'),
      '---\nname: review\ndescription: Corrupted\n---\n\nTampered!\n',
    )

    await expect(
      runInstallerCli({
        argv: [repo, '-t', 'cursor', '--dry-run', '--json'],
        home,
        interactive: false,
      }),
    ).rejects.toThrow('完整性校验失败')

    await expect(
      runInstallerCli({
        argv: [repo, '-t', 'cursor', '--yes', '--json'],
        home,
        interactive: false,
      }),
    ).rejects.toThrow('完整性校验失败')
  })

  it.skipIf(process.platform === 'win32')(
    'replaces old plugin contents and removes deleted skills on upgrade across Codex, Cursor, and Antigravity',
    async () => {
      const dir = await makeTempDir()
      const repo = join(dir, 'repo')
      const home = join(dir, 'home')
      await mkdir(join(home, '.cursor'), { recursive: true })
      await mkdir(join(home, '.gemini/config'), { recursive: true })
      await mkdir(
        join(
          home,
          '.codex/plugins/cache/legacy-market/demo-kit/0.1.0/skills/legacy',
        ),
        {
          recursive: true,
        },
      )
      await writeFile(
        join(home, '.codex/config.toml'),
        '[plugins."demo-kit@legacy-market"]\nenabled = true\n',
      )

      // Fake codex CLI that faithfully manages config.toml and plugins/cache
      const fakeCodexPath = join(home, '.local/bin/codex')
      await mkdir(join(home, '.local/bin'), { recursive: true })
      await writeFile(
        fakeCodexPath,
        `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const codexHome = process.env.CODEX_HOME || path.join(process.env.HOME, '.codex')
const configPath = path.join(codexHome, 'config.toml')
const args = process.argv.slice(2)
const readCfg = () => (fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '')
const removeSection = (text, header) => {
  const lines = text.split(/\\r?\\n/)
  const out = []
  let skipping = false
  for (const line of lines) {
    if (/^\\s*\\[/.test(line)) skipping = line.trim() === header
    if (!skipping) out.push(line)
  }
  return out.join('\\n').replace(/\\n{3,}/g, '\\n\\n').trim() + '\\n'
}
if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'add') {
  const root = args[3]
  const m = JSON.parse(fs.readFileSync(path.join(root, '.agents/plugins/marketplace.json'), 'utf8'))
  let cfg = removeSection(readCfg(), '[marketplaces.' + m.name + ']')
  cfg += '\\n[marketplaces.' + m.name + ']\\nsource_type = "local"\\nsource = ' + JSON.stringify(root) + '\\n'
  fs.writeFileSync(configPath, cfg)
  console.log(JSON.stringify({ marketplaceName: m.name, installedRoot: root }))
} else if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'remove') {
  const name = args[3]
  const cfg = removeSection(readCfg(), '[marketplaces.' + name + ']')
  fs.writeFileSync(configPath, cfg)
  console.log(JSON.stringify({ marketplaceName: name }))
} else if (args[0] === 'plugin' && args[1] === 'add') {
  const nativeId = args[2]
  const [name, market] = nativeId.split('@')
  const cfgText = readCfg()
  const srcMatch = new RegExp('\\\\[marketplaces\\\\.' + market.replace(/[-/\\\\^$*+?.()|[\\]{}]/g, '\\\\$&') + '\\\\][\\\\s\\\\S]*?source = "([^"]+)"').exec(cfgText)
  const marketRoot = srcMatch[1]
  const srcDir = path.join(marketRoot, 'plugins', name)
  const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, 'plugin.json'), 'utf8'))
  const cacheDir = path.join(codexHome, 'plugins/cache', market, name, manifest.version || '1.0.0')
  fs.rmSync(cacheDir, { recursive: true, force: true })
  fs.cpSync(srcDir, cacheDir, { recursive: true })
  let cfg = removeSection(cfgText, '[plugins."' + nativeId + '"]')
  cfg += '\\n[plugins."' + nativeId + '"]\\nenabled = true\\n'
  fs.writeFileSync(configPath, cfg)
  console.log(JSON.stringify({ pluginId: nativeId, installedPath: cacheDir }))
} else if (args[0] === 'plugin' && args[1] === 'remove') {
  const nativeId = args[2]
  const [name, market] = nativeId.split('@')
  const cfg = removeSection(readCfg(), '[plugins."' + nativeId + '"]')
  fs.writeFileSync(configPath, cfg)
  fs.rmSync(path.join(codexHome, 'plugins/cache', market, name), { recursive: true, force: true })
  console.log(JSON.stringify({ pluginId: nativeId }))
}
`,
      )
      await chmod(fakeCodexPath, 0o755)

      // Build v1 with skill `a` and skill `review`
      await mkdir(join(repo, 'agentweave/skills/a'), { recursive: true })
      await mkdir(join(repo, 'agentweave/skills/review'), { recursive: true })
      await writeFile(
        join(repo, 'agentweave/plugin.json'),
        JSON.stringify({
          name: 'demo-kit',
          version: '1.0.0',
          description: 'v1',
        }),
      )
      await writeFile(
        join(repo, 'agentweave/skills/a/SKILL.md'),
        '---\nname: a\ndescription: Temporary skill A\n---\n# Skill A\n',
      )
      await writeFile(
        join(repo, 'agentweave/skills/review/SKILL.md'),
        '---\nname: review\ndescription: Keep review skill\n---\n# Review\n',
      )

      await buildPluginProject({
        from: repo,
        targets: ['codex', 'cursor', 'antigravity'],
      })

      await runInstallerCli({
        argv: [repo, '-t', 'codex,cursor,antigravity', '--yes'],
        home,
        interactive: false,
      })

      // v1 assertions: skill `a` exists in all 3 targets and legacy-market plugin is replaced
      expect(
        await readFile(
          join(home, '.cursor/plugins/local/demo-kit/skills/a/SKILL.md'),
          'utf8',
        ),
      ).toContain('Skill A')
      expect(
        await readFile(
          join(home, '.gemini/config/plugins/demo-kit/skills/a/SKILL.md'),
          'utf8',
        ),
      ).toContain('Skill A')
      const codexCfgV1 = await readFile(
        join(home, '.codex/config.toml'),
        'utf8',
      )
      expect(codexCfgV1).not.toContain('demo-kit@legacy-market')
      const marketsV1 = await readdir(
        join(home, '.codex/plugins/agentweave-marketplaces'),
      )
      expect(marketsV1).toHaveLength(1)
      expect(
        await readFile(
          join(
            home,
            '.codex/plugins/cache',
            marketsV1[0],
            'demo-kit/1.0.0/skills/a/SKILL.md',
          ),
          'utf8',
        ),
      ).toContain('Skill A')

      // Upgrade to v2: remove skill `a`
      await rm(join(repo, 'agentweave/skills/a'), {
        recursive: true,
        force: true,
      })
      await writeFile(
        join(repo, 'agentweave/plugin.json'),
        JSON.stringify({
          name: 'demo-kit',
          version: '2.0.0',
          description: 'v2',
        }),
      )
      await buildPluginProject({
        from: repo,
        targets: ['codex', 'cursor', 'antigravity'],
      })

      await runInstallerCli({
        argv: [repo, '-t', 'codex,cursor,antigravity', '--yes'],
        home,
        interactive: false,
      })

      // v2 assertions: skill `a` is completely gone in all 3 targets, only `review` remains
      await expect(
        stat(join(home, '.cursor/plugins/local/demo-kit/skills/a')),
      ).rejects.toMatchObject({ code: 'ENOENT' })
      expect(
        await readFile(
          join(home, '.cursor/plugins/local/demo-kit/skills/review/SKILL.md'),
          'utf8',
        ),
      ).toContain('# Review')

      await expect(
        stat(join(home, '.gemini/config/plugins/demo-kit/skills/a')),
      ).rejects.toMatchObject({ code: 'ENOENT' })
      expect(
        await readFile(
          join(home, '.gemini/config/plugins/demo-kit/skills/review/SKILL.md'),
          'utf8',
        ),
      ).toContain('# Review')

      const codexCfgV2 = await readFile(
        join(home, '.codex/config.toml'),
        'utf8',
      )
      expect(codexCfgV2).not.toContain(marketsV1[0])
      const marketsV2 = await readdir(
        join(home, '.codex/plugins/agentweave-marketplaces'),
      )
      expect(marketsV2).toHaveLength(1)
      expect(marketsV2[0]).not.toBe(marketsV1[0])
      await expect(
        stat(join(home, '.codex/plugins/cache', marketsV1[0])),
      ).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(
        stat(
          join(
            home,
            '.codex/plugins/cache',
            marketsV2[0],
            'demo-kit/2.0.0/skills/a',
          ),
        ),
      ).rejects.toMatchObject({ code: 'ENOENT' })
      expect(
        await readFile(
          join(
            home,
            '.codex/plugins/cache',
            marketsV2[0],
            'demo-kit/2.0.0/skills/review/SKILL.md',
          ),
          'utf8',
        ),
      ).toContain('# Review')
    },
  )

  it('rejects newer manifest versions, newer installApiVersion, and unknown install step types with upgrade guidance', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    await createAndBuildPluginRepo(repo)

    const manifestPath = join(repo, 'agentweave-build.json')
    const original = JSON.parse(await readFile(manifestPath, 'utf8'))

    // 1) Newer manifest version
    await writeFile(
      manifestPath,
      JSON.stringify({ ...original, version: 99 }, null, 2),
    )
    await expect(
      runInstallerCli({
        argv: [repo, '-t', 'cursor', '--yes'],
        home,
        interactive: false,
      }),
    ).rejects.toThrow(/version=99.*@agentweave\/install@latest/)

    // 2) Newer installApiVersion
    await writeFile(
      manifestPath,
      JSON.stringify({ ...original, installApiVersion: 99 }, null, 2),
    )
    await expect(
      runInstallerCli({
        argv: [repo, '-t', 'cursor', '--yes'],
        home,
        interactive: false,
      }),
    ).rejects.toThrow(/installApiVersion=99.*@agentweave\/install@latest/)

    // 3) Unknown step type inside an otherwise valid manifest
    const withUnknownStep = structuredClone(original)
    const cursorEntry = withUnknownStep.targets.find(
      (t: { targetId: string }) => t.targetId === 'cursor',
    )
    cursorEntry.install.steps.push({ type: 'merge-toml', path: '~/.foo.toml' })
    await writeFile(manifestPath, JSON.stringify(withUnknownStep, null, 2))
    await expect(
      runInstallerCli({
        argv: [repo, '-t', 'cursor', '--yes'],
        home,
        interactive: false,
      }),
    ).rejects.toThrow(/merge-toml.*@agentweave\/install@latest/)
    // Fails fast before writing any files for cursor
    await expect(
      stat(join(home, '.cursor/plugins/local/demo-kit')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(process.platform === 'win32')(
    'supports CODEX_HOME outside $HOME while still blocking symlink escapes inside it',
    async () => {
      const dir = await makeTempDir()
      const builtDir = join(dir, 'built-codex')
      await mkdir(join(builtDir, '.codex-plugin'), { recursive: true })
      await writeFile(
        join(builtDir, '.codex-plugin/plugin.json'),
        JSON.stringify({ name: 'ext-kit', version: '1.0.0' }),
      )

      const customCodexHome = join(dir, 'custom-codex-home')
      await mkdir(customCodexHome, { recursive: true })

      const prevCodexHome = process.env.CODEX_HOME
      process.env.CODEX_HOME = customCodexHome
      try {
        const dry = await executeNativeCliStep({
          cli: 'codex',
          home: homedir(),
          pluginName: 'ext-kit',
          builtDir,
          dryRun: true,
        })
        expect(dry.paths).toHaveLength(1)
        expect(dry.paths[0].startsWith(customCodexHome)).toBe(true)

        // A symlink inside customCodexHome escaping outside customCodexHome must be blocked
        const outside = join(dir, 'outside-codex')
        await mkdir(outside, { recursive: true })
        await symlink(outside, join(customCodexHome, 'plugins'), 'dir')
        await expect(
          executeNativeCliStep({
            cli: 'codex',
            home: homedir(),
            pluginName: 'ext-kit',
            builtDir,
            dryRun: true,
          }),
        ).rejects.toThrow('符号链接')
      } finally {
        if (prevCodexHome === undefined) delete process.env.CODEX_HOME
        else process.env.CODEX_HOME = prevCodexHome
      }
    },
  )
})
