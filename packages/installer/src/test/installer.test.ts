import {
  buildPluginProject,
  defineAdapter,
  loadTsModule,
  type UnifiedAdapter,
} from '@agentweave/core'
import { BUILD_MANIFEST_FILE, type BuildManifest } from '@agentweave/protocol'
import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { installFromBuildManifest, runInstallerCli } from '../index.js'

const exec = promisify(execFile)
const tempDirs: string[] = []

async function makeTempDir(prefix = 'agentweave-installer-test-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

async function createAndBuildPluginRepo(root: string) {
  await mkdir(join(root, 'agentweave/skills/review'), { recursive: true })
  await mkdir(join(root, 'agentweave/rules'), { recursive: true })
  await mkdir(join(root, 'agentweave/.pi'), { recursive: true })
  await writeFile(
    join(root, 'agentweave/plugin.json'),
    JSON.stringify({
      name: 'demo-kit',
      version: '1.2.0',
      description: 'Pre-built cross-platform kit',
    }),
  )
  await writeFile(
    join(root, 'agentweave/skills/review/SKILL.md'),
    '---\nname: review\ndescription: Review code\n---\n\nCheck diffs.\n',
  )
  await writeFile(
    join(root, 'agentweave/mcp.json'),
    JSON.stringify({
      mcpServers: {
        docs: {
          url: 'https://docs.example.test/mcp',
          headers: { Authorization: 'Bearer ${API_TOKEN}' },
        },
      },
    }),
  )
  await writeFile(
    join(root, 'agentweave/rules/style.md'),
    'Keep functions small.\n',
  )
  await writeFile(join(root, 'agentweave/.pi/pi-note.txt'), 'hello pi\n')

  const piAdapter = (
    await loadTsModule<{ default: UnifiedAdapter }>(
      resolve(import.meta.dirname, '../../../../examples/pi-adapter/index.ts'),
    )
  ).default

  const opencodeAdapter = (
    await loadTsModule<{ default: UnifiedAdapter }>(
      resolve(
        import.meta.dirname,
        '../../../../examples/opencode-adapter/adapter.ts',
      ),
    )
  ).default

  const unsupportedAdapter = defineAdapter({
    id: 'exotic',
    name: 'Exotic',
    compile(_source, ctx) {
      return ctx.compileDefault()
    },
    buildInstallPlan() {
      return {
        method: 'unsupported',
        supported: false,
        unsupportedReason: '需要自定义运行时插件安装',
        steps: [],
      }
    },
  })

  return buildPluginProject({
    from: root,
    extraAdapters: [piAdapter, opencodeAdapter, unsupportedAdapter],
    targets: ['cursor', 'antigravity', 'pi', 'opencode', 'exotic'],
  })
}

describe('@agentweave/install standalone build-artifact installer', () => {
  it('installs built packages to Cursor, Antigravity, Pi, and OpenCode purely from agentweave-build.json without any adapter plugins installed', async () => {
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
      argv: [
        repo,
        '-t',
        'cursor,antigravity',
        '-t',
        'pi',
        '-t',
        'opencode',
        '--yes',
      ],
      home,
      interactive: false,
      log: (line) => logs.push(line),
    })

    expect(result?.plugins).toEqual(['demo-kit'])
    expect(result?.results.map((r) => [r.targetId, r.method])).toEqual([
      ['cursor', 'package'],
      ['antigravity', 'package'],
      ['pi', 'partial'],
      ['opencode', 'unpack'],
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

    // OpenCode shared skills + opencode.json merge
    expect(
      await readFile(join(home, '.agents/skills/review/SKILL.md'), 'utf8'),
    ).toContain('Check diffs.')
    const ocConfig = JSON.parse(
      await readFile(join(home, '.config/opencode/opencode.json'), 'utf8'),
    )
    expect(ocConfig.mcp.docs).toEqual({
      type: 'remote',
      url: 'https://docs.example.test/mcp',
      headers: { Authorization: 'Bearer {env:API_TOKEN}' },
    })

    // Must not create ~/AgentWeave central repository
    await expect(stat(join(home, 'AgentWeave'))).rejects.toThrow()
  })

  it('clones a remote Git repository into a temp dir, installs selected targets, and cleans up', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'remote-repo')
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    await mkdir(join(home, '.pi/agent'), { recursive: true })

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
  })
})
