import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BUILD_MANIFEST_FILE,
  buildPluginProject,
  defineAdapter,
  encodeStandardMcpForVariant,
  loadTsModule,
  normalizeStandardMcpServer,
  runCoreCli,
  type UnifiedAdapter,
} from '../index.js'
import { makeTempDir, createSamplePluginRepo } from './manifest-fixture.js'

describe('@agentweave/core standard MCP codec & v2 build manifest', () => {
  it('normalizes neutral MCP servers and encodes per platform variant', () => {
    const normalized = normalizeStandardMcpServer({
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: '${env:API_KEY}', OTHER: '{env:SECOND}' },
    })
    expect(normalized).toEqual({
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: '${API_KEY}', OTHER: '${SECOND}' },
    })

    expect(
      encodeStandardMcpForVariant(
        'docs',
        { url: 'https://a.test/mcp' },
        'antigravity',
      ),
    ).toEqual({ serverUrl: 'https://a.test/mcp' })

    expect(
      encodeStandardMcpForVariant(
        'runner',
        normalized as Record<string, unknown>,
        'cursor',
      ),
    ).toEqual({
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: '${env:API_KEY}', OTHER: '${env:SECOND}' },
    })

    expect(
      encodeStandardMcpForVariant(
        'runner',
        normalized as Record<string, unknown>,
        'opencode',
      ),
    ).toEqual({
      type: 'local',
      command: ['node', 'server.js'],
      environment: { TOKEN: '{env:API_KEY}', OTHER: '{env:SECOND}' },
    })
  })

  it('emits v2 build manifest with declarative install plans for builtin, Pi (partial), and marks non-plugin platforms (OpenCode) as unsupported by standalone installer', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await createSamplePluginRepo(repo)

    const opencodeAdapter = (
      await loadTsModule<{ default: UnifiedAdapter }>(
        resolve(
          import.meta.dirname,
          '../../../../examples/opencode-adapter/adapter.ts',
        ),
      )
    ).default

    const exoticAdapter = defineAdapter({
      id: 'exotic',
      name: 'ExoticAgent',
      compile(source, ctx) {
        return ctx.compileDefault()
      },
      buildInstallPlan() {
        return {
          method: 'unsupported',
          supported: false,
          unsupportedReason: 'ExoticAgent 需要本地数据库迁移，不支持静态安装',
          steps: [],
        }
      },
    })

    const manifest = await buildPluginProject({
      from: repo,
      extraAdapters: [opencodeAdapter, exoticAdapter],
      targets: [
        'codex',
        'claude',
        'cursor',
        'antigravity',
        'pi',
        'opencode',
        'exotic',
      ],
    })

    expect(manifest.version).toBe(2)
    expect(manifest.installApiVersion).toBe(1)

    const byTarget = new Map(manifest.targets.map((t) => [t.targetId, t]))

    expect(byTarget.get('codex')?.install).toMatchObject({
      method: 'native-cli',
      supported: true,
      steps: [
        { type: 'native-cli', cli: 'codex' },
        {
          type: 'upsert-instruction-block',
          path: '~/.codex/AGENTS.md',
          overridePaths: ['~/.codex/AGENTS.override.md'],
          blockId: 'agentweave:demo-kit',
          content: 'Keep functions small.',
        },
      ],
    })
    expect(byTarget.get('claude')?.install).toMatchObject({
      method: 'native-cli',
      supported: true,
      steps: [
        { type: 'native-cli', cli: 'claude' },
        {
          type: 'upsert-instruction-block',
          path: '~/.claude/CLAUDE.md',
          blockId: 'agentweave:demo-kit',
          content: 'Keep functions small.',
        },
      ],
    })
    expect(byTarget.get('cursor')?.install).toMatchObject({
      method: 'package',
      supported: true,
      steps: [
        { type: 'copy-dir', to: '~/.cursor/plugins/local/{{pluginName}}' },
      ],
    })
    expect(byTarget.get('antigravity')?.install).toMatchObject({
      method: 'package',
      supported: true,
      steps: [
        { type: 'copy-dir', to: '{{antigravityRoot}}/plugins/{{pluginName}}' },
      ],
    })

    // Pi partial adapter emits package copy + settings.json registration + mcp.json merge + rules fallback block
    expect(byTarget.get('pi')?.install).toMatchObject({
      method: 'partial',
      supported: true,
      steps: [
        {
          type: 'copy-dir',
          to: '~/.pi/agent/agentweave-packages/{{pluginName}}',
        },
        {
          type: 'register-json-array',
          path: '~/.pi/agent/settings.json',
          key: 'packages',
          value: '~/.pi/agent/agentweave-packages/{{pluginName}}',
        },
        {
          type: 'merge-json',
          path: '~/.pi/agent/mcp.json',
          key: 'mcpServers',
        },
        {
          type: 'upsert-instruction-block',
          path: '~/.pi/agent/AGENTS.md',
          blockId: 'agentweave:demo-kit',
          content: 'Keep functions small.',
        },
      ],
    })

    // OpenCode (`pluginSupport: 'none'`) has no standalone plugin package;
    // `@agentweave/install` does not unpack into shared global dirs (use AgentWeave management instead).
    const opencodeInstall = byTarget.get('opencode')?.install
    expect(opencodeInstall).toMatchObject({
      method: 'unsupported',
      supported: false,
      steps: [],
    })
    expect(opencodeInstall?.unsupportedReason).toContain('不支持独立插件包')

    // Exotic adapter explicitly recorded as unsupported
    expect(byTarget.get('exotic')?.install).toMatchObject({
      method: 'unsupported',
      supported: false,
      unsupportedReason: 'ExoticAgent 需要本地数据库迁移，不支持静态安装',
      steps: [],
    })

    // Verify manifest written on disk matches returned object
    const onDisk = JSON.parse(
      await readFile(join(repo, BUILD_MANIFEST_FILE), 'utf8'),
    )
    expect(onDisk).toEqual(manifest)
  })

  it('runs build via agentweave-core CLI and directs legacy install subcommand to @agentweave/install', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await createSamplePluginRepo(repo)

    const logs: string[] = []
    await runCoreCli(['build', repo, '--target', 'cursor', '--json'], {
      log: (line) => logs.push(line),
    })
    const parsed = JSON.parse(logs.join('\n'))
    expect(parsed.version).toBe(2)
    expect(parsed.targets).toHaveLength(1)
    expect(parsed.targets[0].install.supported).toBe(true)

    await expect(runCoreCli(['install', repo])).rejects.toThrow(
      '@agentweave/install',
    )
  })

  it('loads pure-TS npm adapter packages inside node_modules via agentweave.config.ts without JS compilation', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await createSamplePluginRepo(repo)

    // Simulate a pure TypeScript npm package inside node_modules (no JS build!)
    const pkgDir = join(repo, 'node_modules/agentweave-adapter-tsdemo')
    await mkdir(join(pkgDir, 'src'), { recursive: true })
    await writeFile(
      join(pkgDir, 'package.json'),
      JSON.stringify({
        name: 'agentweave-adapter-tsdemo',
        version: '1.0.0',
        type: 'module',
        exports: { '.': './src/index.ts' },
      }),
    )
    await writeFile(
      join(pkgDir, 'src/index.ts'),
      `import { defineAdapter } from '@agentweave/core'
export interface DemoNote { label: string }
const note: DemoNote = { label: 'pure-ts' }
export default defineAdapter({
  id: 'tsdemo',
  name: 'TS Demo (' + note.label + ')',
  root: '~/.tsdemo',
  pluginSpec: {
    installDir: '~/.tsdemo/plugins',
    manifestPath: 'plugin.json',
    mcpPath: 'mcp.json',
  },
})
`,
    )

    await writeFile(
      join(repo, 'agentweave.config.ts'),
      `import { defineConfig } from '@agentweave/core'
import tsdemo from 'agentweave-adapter-tsdemo'

export default defineConfig({
  targets: ['cursor', 'tsdemo'],
  adapters: [tsdemo],
})
`,
    )

    const manifest = await buildPluginProject({ from: repo })
    const tsdemoTarget = manifest.targets.find((t) => t.targetId === 'tsdemo')
    expect(tsdemoTarget?.install).toMatchObject({
      targetName: 'TS Demo (pure-ts)',
      method: 'package',
      supported: true,
      steps: [{ type: 'copy-dir', to: '~/.tsdemo/plugins/{{pluginName}}' }],
    })
  })
})
