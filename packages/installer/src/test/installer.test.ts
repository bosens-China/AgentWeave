import { buildPluginProject } from '@agentweave/core'
import { BUILD_MANIFEST_FILE, type BuildManifest } from '@agentweave/protocol'
import { mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { detectInstalledTarget } from '../detect.js'
import {
  installFromBuildManifest,
  loadBuildArtifacts,
  runInstallerCli,
} from '../index.js'
import {
  makeTempDir,
  createAndBuildPluginRepo,
  exec,
} from './installer-fixture.js'

async function installFixtureCommands(home: string) {
  const bin = join(home, '.local/bin')
  await mkdir(bin, { recursive: true })
  for (const name of ['cursor', 'pi']) {
    await writeFile(
      join(bin, process.platform === 'win32' ? name + '.cmd' : name),
      '',
      { mode: 0o755 },
    )
  }
}

describe('@agentweave/install standalone build-artifact installer', () => {
  it('ignores residual official config directories for automatic selection, including a custom Pi root', async () => {
    const dir = await makeTempDir()
    const home = join(dir, 'home')
    const piRoot = join(dir, 'old-pi')
    await mkdir(home)
    await mkdir(piRoot)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('PI_CODING_AGENT_DIR', piRoot)
    vi.stubEnv('PATH', '')
    try {
      expect(await detectInstalledTarget('pi', undefined, home)).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
    const repo = join(dir, 'repo')
    await createAndBuildPluginRepo(repo)
    for (const path of ['.cursor', '.gemini/config', '.pi/agent'])
      await mkdir(join(home, path), { recursive: true })
    expect(
      await detectInstalledTarget(
        'custom',
        {
          targetName: 'Custom',
          method: 'package',
          supported: true,
          steps: [],
          detectPaths: ['~/.cursor'],
        },
        home,
      ),
    ).toBe(true)
    const opts = { home, log: () => {} }
    await expect(
      runInstallerCli({
        ...opts,
        argv: [repo, '--all', '--dry-run'],
        interactive: false,
      }),
    ).rejects.toThrow('未检测到')
    await expect(
      runInstallerCli({
        ...opts,
        argv: [repo, '--dry-run'],
        interactive: true,
        prompt: async () => 'all',
      }),
    ).rejects.toThrow('未检测到')
    const explicit = await runInstallerCli({
      ...opts,
      argv: [repo, '-t', 'pi', '--dry-run'],
      interactive: false,
    })
    expect(explicit?.results.map((item) => item.targetId)).toEqual(['pi'])
  })

  it('installs built plugin packages to Cursor, Antigravity, and Pi purely from agentweave-build.json and rejects non-plugin platforms (OpenCode)', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')

    // Pre-existing user configs that must be preserved during merge
    await mkdir(join(home, '.cursor'), { recursive: true })
    await mkdir(join(home, '.gemini/config'), { recursive: true })
    await mkdir(join(home, '.pi/agent'), { recursive: true })
    await mkdir(join(home, '.config/opencode'), { recursive: true })
    await writeFile(
      join(home, '.pi/agent/settings.json'),
      JSON.stringify({ theme: 'dark', packages: ['/existing/pkg'] }, null, 2),
    )
    await writeFile(
      join(home, '.pi/agent/mcp.json'),
      `{\n  // Keep existing MCP entry with URL containing //\n  "mcpServers": {\n    "keep": { "url": "https://keep.example.test/mcp", },\n  },\n}\n`,
    )

    await createAndBuildPluginRepo(repo)

    const logs: string[] = []
    const result = await runInstallerCli({
      argv: [repo, '-t', 'cursor,antigravity', '-t', 'pi', '--yes'],
      home,
      interactive: false,
      log: (line) => logs.push(line),
    })

    expect(result?.plugins).toEqual(['demo-kit'])
    expect(result?.results.map((r) => [r.targetId, r.method])).toEqual([
      ['cursor', 'package'],
      ['antigravity', 'package'],
      ['pi', 'partial'],
    ])

    // Cursor pre-built package copied intact
    expect(
      await readFile(
        join(home, '.cursor/plugins/local/demo-kit/rules/style.mdc'),
        'utf8',
      ),
    ).toContain('alwaysApply: true')

    // Antigravity pre-built package copied intact
    const agyMcp = JSON.parse(
      await readFile(
        join(home, '.gemini/config/plugins/demo-kit/mcp_config.json'),
        'utf8',
      ),
    )
    expect(agyMcp.mcpServers.docs.serverUrl).toBe(
      'https://docs.example.test/mcp',
    )

    // Pi package + settings.json registration + mcp.json merge (preserving existing entries)
    expect(
      await readFile(
        join(home, '.pi/agent/agentweave-packages/demo-kit/pi-note.txt'),
        'utf8',
      ),
    ).toBe('hello pi\n')
    const piSettings = JSON.parse(
      await readFile(join(home, '.pi/agent/settings.json'), 'utf8'),
    )
    expect(piSettings.theme).toBe('dark')
    expect(piSettings.packages).toEqual([
      '/existing/pkg',
      join(home, '.pi/agent/agentweave-packages/demo-kit'),
    ])
    const piMcp = JSON.parse(
      await readFile(join(home, '.pi/agent/mcp.json'), 'utf8'),
    )
    expect(piMcp.mcpServers.keep).toEqual({
      url: 'https://keep.example.test/mcp',
    })
    expect(piMcp.mcpServers.docs.url).toBe('https://docs.example.test/mcp')

    // Non-plugin platform (OpenCode) is explicitly rejected by standalone installer with guidance
    await expect(
      runInstallerCli({
        argv: [repo, '-t', 'opencode', '--yes'],
        home,
        interactive: false,
      }),
    ).rejects.toThrow('不支持独立插件包')

    // Must not create ~/AgentWeave central repository or pollute shared ~/.agents/skills
    await expect(stat(join(home, 'AgentWeave'))).rejects.toThrow()
    await expect(stat(join(home, '.agents/skills/review'))).rejects.toThrow()
  })

  it('clones a remote Git repository into a temp dir, installs selected targets, and cleans up', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'remote-repo')
    const home = join(dir, 'home')
    await installFixtureCommands(home)

    await createAndBuildPluginRepo(repo)

    // Turn `repo` into a real git repository and clone via `file://` URL
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    }
    await exec('git', ['init'], { cwd: repo, env: gitEnv })
    await exec('git', ['add', '.'], { cwd: repo, env: gitEnv })
    await exec('git', ['commit', '-m', 'add built artifacts'], {
      cwd: repo,
      env: gitEnv,
    })

    const logs: string[] = []
    const result = await runInstallerCli({
      argv: [pathToFileURL(repo).href, '--all', '--yes', '--json'],
      home,
      interactive: false,
      log: (line) => logs.push(line),
    })

    expect(result?.results.map((r) => r.targetId).sort()).toEqual([
      'cursor',
      'pi',
    ])
    const jsonOut = JSON.parse(logs.join('\n'))
    expect(jsonOut.plugins).toEqual(['demo-kit'])
    expect(
      await readFile(
        join(home, '.cursor/plugins/local/demo-kit/skills/review/SKILL.md'),
        'utf8',
      ),
    ).toContain('Check diffs.')
  })

  it('rejects repositories without Core build artifacts (no source fallback)', async () => {
    const dir = await makeTempDir()
    const rawRepo = join(dir, 'unbuilt-repo')
    const home = join(dir, 'home')
    await mkdir(join(rawRepo, 'agentweave'), { recursive: true })
    await writeFile(
      join(rawRepo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'unbuilt', version: '1.0.0' }),
    )

    await expect(
      runInstallerCli({
        argv: [rawRepo, '-t', 'cursor', '--yes'],
        home,
        interactive: false,
      }),
    ).rejects.toThrow(BUILD_MANIFEST_FILE)
  })

  it('supports interactive multi-select and --dry-run without modifying disk', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    await createAndBuildPluginRepo(repo)

    const logs: string[] = []
    const answers = ['cursor,antigravity']
    const result = await runInstallerCli({
      argv: [repo, '--dry-run'],
      home,
      interactive: true,
      prompt: async () => answers.shift() ?? '',
      log: (line) => logs.push(line),
    })

    expect(result?.dryRun).toBe(true)
    expect(result?.results.map((r) => r.targetId)).toEqual([
      'cursor',
      'antigravity',
    ])
    await expect(
      stat(join(home, '.cursor/plugins/local/demo-kit')),
    ).rejects.toThrow()
  })

  it.skipIf(process.platform === 'win32')(
    'accepts platform symlinks within the home and blocks links that leave it',
    async () => {
      const dir = await makeTempDir()
      const repo = join(dir, 'repo')
      const home = join(dir, 'home')
      const externalConfig = join(dir, 'external-config')
      const platformConfig = join(home, '.cursor')
      const localConfig = join(home, 'local-config')
      await mkdir(externalConfig)
      await mkdir(localConfig, { recursive: true })
      await symlink(externalConfig, platformConfig, 'dir')
      await mkdir(join(repo, 'agentweave/skills/review'), { recursive: true })
      await writeFile(
        join(repo, 'agentweave/plugin.json'),
        '{"name":"local-demo"}',
      )
      await writeFile(
        join(repo, 'agentweave/skills/review/SKILL.md'),
        '---\nname: review\ndescription: Review changes\n---\nReview.\n',
      )
      await buildPluginProject({ from: repo, targets: ['cursor'] })
      const install = () =>
        runInstallerCli({
          argv: [repo, '-t', 'cursor', '--yes'],
          home,
          interactive: false,
        })

      await expect(install()).rejects.toThrow('符号链接')
      await expect(stat(join(externalConfig, 'plugins'))).rejects.toMatchObject(
        {
          code: 'ENOENT',
        },
      )
      await rm(platformConfig)
      await symlink(localConfig, platformConfig, 'dir')
      await install()
      expect(
        (
          await stat(join(localConfig, 'plugins/local/local-demo'))
        ).isDirectory(),
      ).toBe(true)
    },
  )

  it('reports clear errors for unsupported targets and blocks path traversal in malicious manifests', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')
    await createAndBuildPluginRepo(repo)

    await expect(
      runInstallerCli({
        argv: [repo, '-t', 'exotic', '--yes'],
        home,
        interactive: false,
      }),
    ).rejects.toThrow('需要自定义运行时插件安装')

    // Malicious build manifest attempting path traversal outside home
    const evilBuildDir = join(dir, 'evil-dist')
    await mkdir(join(evilBuildDir, 'evil/p'), { recursive: true })
    await writeFile(join(evilBuildDir, 'evil/p/file.txt'), 'pwned')
    const evilManifest: BuildManifest = {
      version: 2,
      pluginName: 'p',
      sourceDir: 'agentweave',
      outDir: 'dist',
      targets: [
        {
          targetId: 'evil',
          pluginName: 'p',
          dir: 'evil/p',
          files: 1,
          warnings: [],
          install: {
            targetName: 'Evil',
            method: 'package',
            supported: true,
            steps: [{ type: 'copy-dir', to: '~/../outside-home' }],
          },
        },
      ],
    }

    await expect(
      installFromBuildManifest({
        buildDir: evilBuildDir,
        manifest: evilManifest,
        targets: ['evil'],
        home,
      }),
    ).rejects.toThrow('主目录')

    await expect(loadBuildArtifacts(repo, 'C:\\outside')).rejects.toThrow(
      '--dir',
    )
  })

  it('filters --plugin before deduplicating targets and aggregates supported targets in multi-plugin manifests', async () => {
    const dir = await makeTempDir()
    const buildDir = join(dir, 'multi-dist')
    const home = join(dir, 'home')
    await installFixtureCommands(home)

    await mkdir(join(buildDir, 'alpha/cursor'), { recursive: true })
    await writeFile(join(buildDir, 'alpha/cursor/a.txt'), 'alpha-cursor')
    await mkdir(join(buildDir, 'beta/cursor'), { recursive: true })
    await writeFile(join(buildDir, 'beta/cursor/b.txt'), 'beta-cursor')
    await mkdir(join(buildDir, 'beta/pi'), { recursive: true })
    await writeFile(join(buildDir, 'beta/pi/p.txt'), 'beta-pi')

    const manifest: BuildManifest = {
      version: 2,
      pluginName: 'alpha',
      plugins: ['alpha', 'beta'],
      sourceDir: 'agentweave',
      outDir: 'dist',
      targets: [
        {
          targetId: 'cursor',
          pluginName: 'alpha',
          dir: 'alpha/cursor',
          files: 1,
          warnings: [],
          install: {
            targetName: 'Cursor',
            method: 'package',
            supported: true,
            detectPaths: ['~/.cursor'],
            steps: [{ type: 'copy-dir', to: '~/.cursor/plugins/local/alpha' }],
          },
        },
        {
          // alpha does NOT support pi, while beta DOES support pi
          targetId: 'pi',
          pluginName: 'alpha',
          dir: 'alpha/cursor',
          files: 1,
          warnings: [],
          install: {
            targetName: 'Pi',
            method: 'unsupported',
            supported: false,
            detectPaths: ['~/.pi/agent'],
            unsupportedReason: 'alpha 无 Pi 产物',
            steps: [],
          },
        },
        {
          targetId: 'cursor',
          pluginName: 'beta',
          dir: 'beta/cursor',
          files: 1,
          warnings: [],
          install: {
            targetName: 'Cursor',
            method: 'package',
            supported: true,
            detectPaths: ['~/.cursor'],
            steps: [{ type: 'copy-dir', to: '~/.cursor/plugins/local/beta' }],
          },
        },
        {
          targetId: 'pi',
          pluginName: 'beta',
          dir: 'beta/pi',
          files: 1,
          warnings: [],
          install: {
            targetName: 'Pi',
            method: 'partial',
            supported: true,
            detectPaths: ['~/.pi/agent'],
            steps: [
              { type: 'copy-dir', to: '~/.pi/agent/agentweave-packages/beta' },
            ],
          },
        },
      ],
    }
    await writeFile(
      join(buildDir, BUILD_MANIFEST_FILE),
      JSON.stringify(manifest, null, 2),
    )

    // 1. `--all` across both plugins aggregates `pi` as supported (from beta) and skips alpha's unsupported `pi` entry cleanly
    const allRes = await runInstallerCli({
      argv: [buildDir, '--all', '--yes'],
      home,
      interactive: false,
    })
    expect(
      allRes?.results.map((r) => `${r.pluginName}:${r.targetId}`).sort(),
    ).toEqual(['alpha:cursor', 'beta:cursor', 'beta:pi'])

    // 2. `--plugin alpha --all` filters to alpha BEFORE building targets, so `pi` (unsupported for alpha) is not selected
    const alphaOnly = await runInstallerCli({
      argv: [buildDir, '--plugin', 'alpha', '--all', '--dry-run'],
      home,
      interactive: false,
    })
    expect(
      alphaOnly?.results.map((r) => `${r.pluginName}:${r.targetId}`),
    ).toEqual(['alpha:cursor'])
  })
})
