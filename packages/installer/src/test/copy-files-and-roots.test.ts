import type { BuildManifest } from '@agentweave/protocol'
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveBuiltinTargetRoot, resolveSafeHomePath } from '../detect.js'
import { executeCopyFilesStep } from '../copy-files-step.js'
import { installFromBuildManifest } from '../execute.js'
import { executeNativeCliStep } from '../native-install.js'
import { uninstallPlugin } from '../uninstall.js'
import { makeTempDir } from './installer-fixture.js'

describe('@agentweave/install copy-files step, {{codexRoot}}/{{piRoot}}, and Codex marketplace filtering', () => {
  it('resolves {{codexRoot}} and {{piRoot}} with default roots and env overrides while blocking traversal', async () => {
    const dir = await makeTempDir('aw-roots-')
    const fakeHome = join(dir, 'home')
    await mkdir(fakeHome, { recursive: true })

    expect(await resolveBuiltinTargetRoot('codex', fakeHome)).toBe(
      join(fakeHome, '.codex'),
    )
    expect(await resolveBuiltinTargetRoot('pi', fakeHome)).toBe(
      join(fakeHome, '.pi/agent'),
    )
    expect(
      await resolveSafeHomePath(
        fakeHome,
        '{{codexRoot}}/agents',
        'demo',
        'copy-files.to',
      ),
    ).toBe(join(fakeHome, '.codex/agents'))
    expect(
      await resolveSafeHomePath(
        fakeHome,
        '{{piRoot}}/agentweave-packages/{{pluginName}}',
        'demo',
        'copy-dir.to',
      ),
    ).toBe(join(fakeHome, '.pi/agent/agentweave-packages/demo'))

    await expect(
      resolveSafeHomePath(
        fakeHome,
        '{{codexRoot}}/../../outside',
        'demo',
        'copy-files.to',
      ),
    ).rejects.toThrow('主目录')

    // Test external CODEX_HOME and PI_CODING_AGENT_DIR outside $HOME (active when home === homedir())
    const extCodex = join(dir, 'ext-codex')
    const extPi = join(dir, 'ext-pi')
    await mkdir(extCodex, { recursive: true })
    await mkdir(extPi, { recursive: true })

    const prevCodex = process.env.CODEX_HOME
    const prevPi = process.env.PI_CODING_AGENT_DIR
    process.env.CODEX_HOME = extCodex
    process.env.PI_CODING_AGENT_DIR = extPi
    try {
      expect(await resolveBuiltinTargetRoot('codex', homedir())).toBe(extCodex)
      expect(await resolveBuiltinTargetRoot('pi', homedir())).toBe(extPi)
      expect(
        await resolveSafeHomePath(
          homedir(),
          '{{codexRoot}}/agents',
          'demo',
          'copy-files.to',
        ),
      ).toBe(join(extCodex, 'agents'))
      expect(
        await resolveSafeHomePath(
          homedir(),
          '{{piRoot}}/settings.json',
          'demo',
          'register-json-array.path',
        ),
      ).toBe(join(extPi, 'settings.json'))
      await expect(
        resolveSafeHomePath(
          homedir(),
          '{{codexRoot}}/../escape',
          'demo',
          'copy-files.to',
        ),
      ).rejects.toThrow('非法路径段')
    } finally {
      if (prevCodex === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = prevCodex
      if (prevPi === undefined) delete process.env.PI_CODING_AGENT_DIR
      else process.env.PI_CODING_AGENT_DIR = prevPi
    }
  })

  it('skips linked Codex agent directories during uninstall and upgrade without agents', async () => {
    const base = await makeTempDir()
    const home = join(base, 'home')
    const external = join(base, 'shared')
    const file = join(external, 'review.toml')
    await mkdir(join(home, '.codex'), { recursive: true })
    await mkdir(external)
    const raw = '# managed-by: agentweave:demo\nname = "review"\n'
    await writeFile(file, raw)
    await symlink(
      external,
      join(home, '.codex/agents'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const options = { home, pluginName: 'demo', targets: ['codex'] }
    for (const dryRun of [true, false]) {
      const result = await uninstallPlugin({ ...options, dryRun })
      expect(result.results[0].paths).toEqual([])
      expect(result.results[0].warnings.join(' ')).toContain('符号链接')
      expect(await readFile(file, 'utf8')).toBe(raw)
    }
    const buildDir = join(base, 'dist')
    await mkdir(join(buildDir, 'codex'), { recursive: true })
    const manifest: BuildManifest = {
      version: 2,
      pluginName: 'demo',
      sourceDir: 'agentweave',
      outDir: 'dist',
      targets: [
        {
          targetId: 'codex',
          dir: 'codex',
          files: 0,
          warnings: [],
          install: {
            targetName: 'Codex',
            supported: true,
            method: 'partial',
            steps: [],
          },
        },
      ],
    }
    await installFromBuildManifest({
      home,
      manifest,
      buildDir,
      targets: ['codex'],
    })
    expect(await readFile(file, 'utf8')).toBe(raw)
  })

  it.each(['review.toml.bak', 'Review.toml'])(
    'preserves backups and handles case-only upgrades from %s',
    async (oldName) => {
      const base = await makeTempDir()
      const home = join(base, 'home')
      const dest = join(home, '.codex/agents')
      const builtDir = join(base, 'dist')
      const marker = '# managed-by: agentweave:demo'
      await mkdir(dest, { recursive: true })
      await mkdir(join(builtDir, 'codex-agents'), { recursive: true })
      const old = join(dest, oldName)
      const current = join(dest, 'review.toml')
      await writeFile(old, marker + '\nname = "old"\n')
      await writeFile(
        join(builtDir, 'codex-agents/review.toml'),
        marker + '\nname = "new"\n',
      )
      const alias = await stat(current).then(
        () => true,
        () => false,
      )
      const options = {
        home,
        builtDir,
        pluginName: 'demo',
        step: {
          type: 'copy-files' as const,
          from: 'codex-agents',
          to: '{{codexRoot}}/agents',
          managedMarker: marker,
        },
      }
      const preview = await executeCopyFilesStep({ ...options, dryRun: true })
      const actual = await executeCopyFilesStep({ ...options, dryRun: false })
      expect(await readFile(current, 'utf8')).toContain('"new"')
      expect(actual.paths).toEqual(preview.paths)
      if (oldName.endsWith('.bak')) {
        expect(actual.paths).not.toContain(old)
        expect(await readFile(old, 'utf8')).toContain('"old"')
      } else if (alias) {
        expect(actual.paths).toEqual([current])
      } else {
        await expect(stat(old)).rejects.toMatchObject({ code: 'ENOENT' })
      }
    },
  )

  it('copies single-level regular files safely, respects managedMarker, protects user files, cleans stale managed files on upgrade, and supports dryRun', async () => {
    const dir = await makeTempDir('aw-copy-files-')
    const home = join(dir, 'home')
    const buildDir = join(dir, 'dist')
    const codexAgentsSrc = join(buildDir, 'codex/demo-kit/codex-agents')
    const codexAgentsDest = join(home, '.codex/agents')

    await mkdir(join(codexAgentsSrc, 'nested-ignored'), { recursive: true })
    await writeFile(
      join(codexAgentsSrc, 'nested-ignored/skip.toml'),
      'should not be copied\n',
    )
    await writeFile(
      join(codexAgentsSrc, 'reviewer.toml'),
      '# managed-by: agentweave:demo-kit\nname = "reviewer"\n',
    )
    await writeFile(
      join(codexAgentsSrc, 'custom.toml'),
      '# managed-by: agentweave:demo-kit\nname = "custom-from-plugin"\n',
    )
    await writeFile(
      join(codexAgentsSrc, 'old-agent.toml'),
      '# managed-by: agentweave:demo-kit\nname = "old-agent"\n',
    )

    // Pre-existing user-authored file and another plugin's managed file in $CODEX_HOME/agents
    await mkdir(codexAgentsDest, { recursive: true })
    await writeFile(
      join(codexAgentsDest, 'custom.toml'),
      '# my hand-crafted codex agent\nname = "user-custom"\n',
    )
    await writeFile(
      join(codexAgentsDest, 'other-plugin.toml'),
      '# managed-by: agentweave:other-kit\nname = "other"\n',
    )

    const manifestV1: BuildManifest = {
      version: 2,
      pluginName: 'demo-kit',
      sourceDir: 'agentweave',
      outDir: 'dist',
      targets: [
        {
          targetId: 'codex',
          pluginName: 'demo-kit',
          dir: 'codex/demo-kit',
          files: 3,
          warnings: [],
          install: {
            targetName: 'Codex',
            method: 'partial',
            supported: true,
            steps: [
              {
                type: 'copy-files',
                from: 'codex-agents',
                to: '{{codexRoot}}/agents',
                managedMarker: '# managed-by: agentweave:demo-kit',
              },
            ],
          },
        },
      ],
    }

    // 1. Dry-run reports warnings and planned writes without modifying disk
    const dry = await installFromBuildManifest({
      buildDir,
      manifest: manifestV1,
      targets: ['codex'],
      home,
      dryRun: true,
    })
    expect(dry.results[0].filesWritten).toBe(2)
    expect(dry.results[0].warnings).toHaveLength(1)
    expect(dry.results[0].warnings[0]).toContain('custom.toml')
    await expect(stat(join(codexAgentsDest, 'reviewer.toml'))).rejects.toThrow()

    // 2. Real v1 install writes reviewer.toml & old-agent.toml, skips user custom.toml, ignores nested dir
    const v1 = await installFromBuildManifest({
      buildDir,
      manifest: manifestV1,
      targets: ['codex'],
      home,
      dryRun: false,
    })
    expect(v1.results[0].filesWritten).toBe(2)
    expect(v1.results[0].warnings[0]).toContain('已保留用户自建文件')
    expect(
      await readFile(join(codexAgentsDest, 'reviewer.toml'), 'utf8'),
    ).toContain('name = "reviewer"')
    expect(
      await readFile(join(codexAgentsDest, 'custom.toml'), 'utf8'),
    ).toContain('user-custom')
    await expect(
      stat(join(codexAgentsDest, 'nested-ignored')),
    ).rejects.toThrow()

    // 3. v2 updates reviewer.toml and drops old-agent.toml -> updates reviewer.toml, cleans old-agent.toml, keeps user & other-plugin
    const buildDirV2 = join(dir, 'dist-v2')
    const codexAgentsSrcV2 = join(buildDirV2, 'codex/demo-kit/codex-agents')
    await mkdir(codexAgentsSrcV2, { recursive: true })
    await writeFile(
      join(codexAgentsSrcV2, 'reviewer.toml'),
      '# managed-by: agentweave:demo-kit\nname = "reviewer-v2"\n',
    )

    // Dry-run v2 must not delete old-agent.toml yet
    await installFromBuildManifest({
      buildDir: buildDirV2,
      manifest: manifestV1,
      targets: ['codex'],
      home,
      dryRun: true,
    })
    expect(
      await readFile(join(codexAgentsDest, 'old-agent.toml'), 'utf8'),
    ).toContain('old-agent')

    // Real v2 removes old-agent.toml and updates reviewer.toml
    const v2 = await installFromBuildManifest({
      buildDir: buildDirV2,
      manifest: manifestV1,
      targets: ['codex'],
      home,
      dryRun: false,
    })
    expect(v2.results[0].filesWritten).toBe(1)
    expect(
      await readFile(join(codexAgentsDest, 'reviewer.toml'), 'utf8'),
    ).toContain('reviewer-v2')
    await expect(
      stat(join(codexAgentsDest, 'old-agent.toml')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    expect(
      await readFile(join(codexAgentsDest, 'custom.toml'), 'utf8'),
    ).toContain('user-custom')
    expect(
      await readFile(join(codexAgentsDest, 'other-plugin.toml'), 'utf8'),
    ).toContain('other-kit')

    // 4. v3 removes copy-files step altogether -> execute.ts cleans remaining managed reviewer.toml
    const manifestV3: BuildManifest = {
      ...manifestV1,
      targets: [
        {
          ...manifestV1.targets[0],
          install: {
            targetName: 'Codex',
            method: 'partial',
            supported: true,
            steps: [],
          },
        },
      ],
    }
    await installFromBuildManifest({
      buildDir: buildDirV2,
      manifest: manifestV3,
      targets: ['codex'],
      home,
      dryRun: false,
    })
    await expect(
      stat(join(codexAgentsDest, 'reviewer.toml')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    expect(
      await readFile(join(codexAgentsDest, 'custom.toml'), 'utf8'),
    ).toContain('user-custom')
  })

  it.skipIf(process.platform === 'win32')(
    'rejects symlinks in source or destination and rejects cross-plugin managedMarker tampering',
    async () => {
      const dir = await makeTempDir('aw-copy-files-sec-')
      const home = join(dir, 'home')
      const buildDir = join(dir, 'dist')
      const srcDir = join(buildDir, 'codex/demo-kit/codex-agents')
      await mkdir(srcDir, { recursive: true })
      const externalFile = join(dir, 'secret.toml')
      await writeFile(externalFile, 'secret = true\n')
      await symlink(externalFile, join(srcDir, 'evil.toml'))

      const makeManifest = (managedMarker: string): BuildManifest => ({
        version: 2,
        pluginName: 'demo-kit',
        sourceDir: 'agentweave',
        outDir: 'dist',
        targets: [
          {
            targetId: 'codex',
            pluginName: 'demo-kit',
            dir: 'codex/demo-kit',
            files: 1,
            warnings: [],
            install: {
              targetName: 'Codex',
              method: 'partial',
              supported: true,
              steps: [
                {
                  type: 'copy-files',
                  from: 'codex-agents',
                  to: '{{codexRoot}}/agents',
                  managedMarker,
                },
              ],
            },
          },
        ],
      })

      // Symlink in source rejected
      await expect(
        installFromBuildManifest({
          buildDir,
          manifest: makeManifest('# managed-by: agentweave:demo-kit'),
          targets: ['codex'],
          home,
        }),
      ).rejects.toThrow('符号链接')

      // Replace with regular file, test symlink in destination rejected
      const buildDir2 = join(dir, 'dist2')
      const srcDir2 = join(buildDir2, 'codex/demo-kit/codex-agents')
      await mkdir(srcDir2, { recursive: true })
      await writeFile(
        join(srcDir2, 'safe.toml'),
        '# managed-by: agentweave:demo-kit\nname = "safe"\n',
      )
      await mkdir(join(home, '.codex/agents'), { recursive: true })
      await symlink(externalFile, join(home, '.codex/agents/safe.toml'))

      await expect(
        installFromBuildManifest({
          buildDir: buildDir2,
          manifest: makeManifest('# managed-by: agentweave:demo-kit'),
          targets: ['codex'],
          home,
        }),
      ).rejects.toThrow('符号链接')

      // Cross-plugin managedMarker tampering rejected
      await expect(
        installFromBuildManifest({
          buildDir: buildDir2,
          manifest: makeManifest('# managed-by: agentweave:other-plugin'),
          targets: ['codex'],
          home,
        }),
      ).rejects.toThrow('不匹配')
    },
  )

  it.skipIf(process.platform === 'win32')(
    'skips codex-agents/ when packing the temporary Codex marketplace bundle',
    async () => {
      const dir = await makeTempDir('aw-codex-market-')
      const home = join(dir, 'home')
      const builtDir = join(dir, 'built-codex')
      await mkdir(join(builtDir, 'skills/review'), { recursive: true })
      await mkdir(join(builtDir, 'codex-agents'), { recursive: true })
      await writeFile(
        join(builtDir, 'plugin.json'),
        JSON.stringify({ name: 'agent-kit', version: '1.0.0' }),
      )
      await writeFile(
        join(builtDir, 'skills/review/SKILL.md'),
        '---\nname: review\ndescription: Review\n---\nCheck.\n',
      )
      await writeFile(
        join(builtDir, 'codex-agents/reviewer.toml'),
        '# managed-by: agentweave:agent-kit\nname = "reviewer"\n',
      )

      // Minimal fake codex CLI
      const binDir = join(home, '.local/bin')
      await mkdir(binDir, { recursive: true })
      const fakeCodex = join(binDir, 'codex')
      await writeFile(
        fakeCodex,
        `#!/usr/bin/env node\nconsole.log(JSON.stringify({ ok: true }))\n`,
      )
      await chmod(fakeCodex, 0o755)

      const outcome = await executeNativeCliStep({
        cli: 'codex',
        home,
        pluginName: 'agent-kit',
        builtDir,
        dryRun: false,
      })

      expect(outcome.filesWritten).toBe(2) // plugin.json + skills/review/SKILL.md (codex-agents skipped)
      const marketRoot = outcome.paths[0]
      const packedPluginEntries = await readdir(
        join(marketRoot, 'plugins/agent-kit'),
      )
      expect(packedPluginEntries).not.toContain('codex-agents')
      expect(packedPluginEntries).toContain('skills')
      expect(packedPluginEntries).toContain('plugin.json')
    },
  )

  it.each(['piRoot', 'legacy-tilde'] as const)(
    'installs and uninstalls Pi cleanly under custom PI_CODING_AGENT_DIR (%s) with zero writes to ~/.pi/agent',
    async (stepStyle) => {
      const dir = await makeTempDir(`aw-pi-env-${stepStyle}-`)
      const fakeHome = join(dir, 'home')
      const customPiRoot = join(dir, 'custom-pi-agent')
      const buildDir = join(dir, 'dist')
      const builtPiDir = join(buildDir, 'pi/pi-demo')

      await mkdir(fakeHome, { recursive: true })
      await mkdir(customPiRoot, { recursive: true })
      await mkdir(join(builtPiDir, 'skills/hello'), { recursive: true })
      await writeFile(
        join(builtPiDir, 'package.json'),
        JSON.stringify(
          {
            name: 'pi-demo',
            version: '1.0.0',
            keywords: ['pi-package'],
            pi: { skills: ['./skills'] },
          },
          null,
          2,
        ),
      )
      await writeFile(
        join(builtPiDir, 'skills/hello/SKILL.md'),
        '---\nname: hello\ndescription: Hello\n---\nHi\n',
      )
      await writeFile(
        join(customPiRoot, 'AGENTS.override.md'),
        '# Custom Pi User Override\n',
      )

      const prefix = stepStyle === 'piRoot' ? '{{piRoot}}' : '~/.pi/agent'
      const manifest: BuildManifest = {
        version: 2,
        pluginName: 'pi-demo',
        sourceDir: 'agentweave',
        outDir: 'dist',
        targets: [
          {
            targetId: 'pi',
            pluginName: 'pi-demo',
            dir: 'pi/pi-demo',
            files: 2,
            warnings: [],
            install: {
              targetName: 'Pi',
              method: 'partial',
              supported: true,
              steps: [
                {
                  type: 'copy-dir',
                  to: `${prefix}/agentweave-packages/{{pluginName}}`,
                },
                {
                  type: 'register-json-array',
                  path: `${prefix}/settings.json`,
                  key: 'packages',
                  value: `${prefix}/agentweave-packages/{{pluginName}}`,
                },
                {
                  type: 'merge-json',
                  path: `${prefix}/mcp.json`,
                  key: 'mcpServers',
                  entries: {
                    docs: { type: 'http', url: 'https://example.com/mcp' },
                  },
                },
                {
                  type: 'upsert-instruction-block',
                  path: `${prefix}/AGENTS.md`,
                  overridePaths: [`${prefix}/AGENTS.override.md`],
                  blockId: 'agentweave:pi-demo',
                  content: 'Follow Pi custom-root rules.',
                },
              ],
            },
          },
        ],
      }

      const prevHome = process.env.HOME
      const prevUserProfile = process.env.USERPROFILE
      const prevPi = process.env.PI_CODING_AGENT_DIR
      process.env.HOME = fakeHome
      process.env.USERPROFILE = fakeHome
      process.env.PI_CODING_AGENT_DIR = customPiRoot

      try {
        const activeHome = homedir()
        const installed = await installFromBuildManifest({
          buildDir,
          manifest,
          targets: ['pi'],
          home: activeHome,
        })
        expect(installed.results).toHaveLength(1)

        // Default ~/.pi/agent must NEVER be created or touched
        await expect(stat(join(activeHome, '.pi/agent'))).rejects.toMatchObject(
          { code: 'ENOENT' },
        )

        const pkgDir = join(customPiRoot, 'agentweave-packages/pi-demo')
        const ownership = JSON.parse(
          await readFile(join(pkgDir, '.agentweave-package.json'), 'utf8'),
        )
        expect(ownership).toMatchObject({
          id: 'pi-demo',
          managedBy: 'installer',
          mcpServers: ['docs'],
        })

        const settings = JSON.parse(
          await readFile(join(customPiRoot, 'settings.json'), 'utf8'),
        )
        expect(settings.packages).toEqual([pkgDir])

        const mcp = JSON.parse(
          await readFile(join(customPiRoot, 'mcp.json'), 'utf8'),
        )
        expect(mcp.mcpServers.docs).toEqual({
          type: 'http',
          url: 'https://example.com/mcp',
        })

        const overrideBefore = await readFile(
          join(customPiRoot, 'AGENTS.override.md'),
          'utf8',
        )
        expect(overrideBefore).toContain('# Custom Pi User Override')
        expect(overrideBefore).toContain('<!-- agentweave:pi-demo:start -->')
        expect(overrideBefore).toContain('Follow Pi custom-root rules.')
        await expect(
          stat(join(customPiRoot, 'AGENTS.md')),
        ).rejects.toMatchObject({ code: 'ENOENT' })

        // Uninstall must clean package, settings.json, and AGENTS.override.md inside customPiRoot
        const uninstalled = await uninstallPlugin({
          pluginName: 'pi-demo',
          targets: ['pi'],
          home: activeHome,
        })
        expect(uninstalled.results).toHaveLength(1)
        expect(uninstalled.results[0].found).toBe(true)
        expect(uninstalled.results[0].warnings.join('\n')).toContain('docs')
        expect(uninstalled.results[0].warnings.join('\n')).toContain(
          join(customPiRoot, 'mcp.json'),
        )

        await expect(stat(pkgDir)).rejects.toMatchObject({ code: 'ENOENT' })
        const settingsAfter = JSON.parse(
          await readFile(join(customPiRoot, 'settings.json'), 'utf8'),
        )
        expect(settingsAfter.packages).toEqual([])
        const overrideAfter = await readFile(
          join(customPiRoot, 'AGENTS.override.md'),
          'utf8',
        )
        expect(overrideAfter.trim()).toBe('# Custom Pi User Override')
        expect(overrideAfter).not.toContain('agentweave:pi-demo')

        // Still zero writes to ~/.pi/agent
        await expect(stat(join(activeHome, '.pi/agent'))).rejects.toMatchObject(
          { code: 'ENOENT' },
        )
      } finally {
        if (prevHome === undefined) delete process.env.HOME
        else process.env.HOME = prevHome
        if (prevUserProfile === undefined) delete process.env.USERPROFILE
        else process.env.USERPROFILE = prevUserProfile
        if (prevPi === undefined) delete process.env.PI_CODING_AGENT_DIR
        else process.env.PI_CODING_AGENT_DIR = prevPi
      }
    },
  )
})
