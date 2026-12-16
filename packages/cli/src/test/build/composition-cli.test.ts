import {
  buildPluginProject,
  encodeBase64,
  encodeJson,
  packBuildArtifacts,
} from '@agentweave/core'
import { RELEASE_BUNDLE_FILE, SOURCE_SNAPSHOT_DIR } from '@agentweave/protocol'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { relocateServer } from '../../adapters/plugin/plugin-runtime.js'
import { readTarGzTree } from '../../central/github/github-release.js'
import { discoverResources } from '../../central/plugin/plugin-discover.js'
import { parseCliArgs } from '../../cli-io.js'
import {
  handleBuildCommand,
  handleUpdateCommand,
} from '../../commands/build.js'
import { makeTempDir } from './fixture.js'

function mockCliCtx(rawArgs: string[], logs: unknown[]) {
  const { values, positionals } = parseCliArgs()
  void positionals
  const parsed = { ...values }
  for (let i = 0; i < rawArgs.length; i += 1) {
    const token = rawArgs[i]
    if (token === '--root') parsed.root = rawArgs[++i]
    else if (token === '--override') {
      parsed.override = [...(parsed.override ?? []), rawArgs[++i]]
    } else if (token === '--pack') parsed.pack = true
    else if (token === '--json') parsed.json = true
  }
  return {
    values: parsed,
    run: (async () => {
      throw new Error('unused')
    }) as never,
    print: (val: unknown) => logs.push(val),
    question: async () => '',
    confirm: async () => true,
    chooseCandidates: async () => [],
    printPlan: () => {},
  }
}

describe('management CLI composition parity, release discovery dedup, and unpacked MCP runtime relocation', () => {
  it('supports `agentweave build --override` and `agentweave update --json`, deduplicates `.agentweave-source` in archives, and relocates `_modules/<ns>/` MCPs', async () => {
    const dir = await makeTempDir()
    const awHome = join(dir, 'aw-home')
    const subMcp = join(dir, 'sub-mcp')
    const hostRepo = join(dir, 'host-repo')

    await mkdir(join(subMcp, 'agentweave'), { recursive: true })
    await writeFile(
      join(subMcp, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'sub-mcp', version: '1.2.0' }),
    )
    await writeFile(
      join(subMcp, 'agentweave/package.json'),
      JSON.stringify({ type: 'module' }),
    )
    await mkdir(join(subMcp, 'agentweave/scripts'), { recursive: true })
    await writeFile(
      join(subMcp, 'agentweave/scripts/index.js'),
      'export const run = true\n',
    )
    await writeFile(
      join(subMcp, 'agentweave/mcp.json'),
      JSON.stringify({
        mcpServers: {
          'sub-service': {
            command: 'node',
            args: ['${PLUGIN_ROOT}/scripts/index.js'],
            options: {
              codex: { cwd: '${PLUGIN_ROOT}' },
              cursor: { cwd: '${PLUGIN_ROOT}' },
            },
          },
        },
      }),
    )

    await mkdir(join(hostRepo, 'agentweave/skills/top-skill'), {
      recursive: true,
    })
    await writeFile(
      join(hostRepo, 'agentweave.config.ts'),
      `export default {
  outDir: 'dist',
  targets: ['cursor', 'claude', 'pi'],
  imports: ['acme/sub-mcp@^1.0.0'],
}\n`,
    )
    await writeFile(
      join(hostRepo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'composed-kit', version: '2.0.0' }),
    )
    await writeFile(
      join(hostRepo, 'agentweave/skills/top-skill/SKILL.md'),
      '---\nname: top-skill\ndescription: Top\n---\nTop body.\n',
    )

    // 1. Static discovery on unbuilt aggregator source repo emits helpful composition warning.
    const staticWarnings: string[] = []
    const staticDiscovered = discoverResources(
      {
        'agentweave.config.ts': encodeBase64(
          await readFile(join(hostRepo, 'agentweave.config.ts'), 'utf8'),
        ),
        'agentweave/plugin.json': encodeJson({
          name: 'composed-kit',
          version: '2.0.0',
        }),
        'agentweave/skills/top-skill/SKILL.md': encodeBase64(
          '---\nname: top-skill\ndescription: Top\n---\nTop body.\n',
        ),
      },
      {},
      'composed-kit',
      undefined,
      staticWarnings,
    )
    expect(staticDiscovered).toHaveLength(1)
    expect(
      staticWarnings.some((w) => w.includes('声明了跨仓聚合 imports')),
    ).toBe(true)

    // 2. Management CLI `agentweave build --override --pack --json`
    const buildLogs: unknown[] = []
    await handleBuildCommand(
      [hostRepo],
      mockCliCtx(
        [
          '--root',
          awHome,
          '--override',
          `acme/sub-mcp=${subMcp}`,
          '--pack',
          '--json',
        ],
        buildLogs,
      ),
    )
    const built = buildLogs[0] as {
      pluginName: string
      pack: { archivePath: string }
    }
    expect(built.pluginName).toBe('composed-kit')
    expect(built.pack.archivePath).toBe(join(hostRepo, RELEASE_BUNDLE_FILE))

    // 3. `discoverResources` over the packed Release `.tar.gz` (which contains `.agentweave-source/composed-kit/`)
    //    must NOT duplicate the plugin from `.agentweave-source/`.
    const archiveBuf = await readFile(built.pack.archivePath)
    const archiveTree = await readTarGzTree(archiveBuf)
    expect(
      Object.keys(archiveTree.files).some((p) =>
        p.startsWith(`${SOURCE_SNAPSHOT_DIR}/composed-kit/`),
      ),
    ).toBe(true)

    const releaseWarnings: string[] = []
    const releaseResources = discoverResources(
      archiveTree.files,
      archiveTree.modes,
      'composed-kit',
      undefined,
      releaseWarnings,
    )
    const discoveredPlugins = releaseResources.filter(
      (r) => r.kind === 'plugin',
    )
    expect(discoveredPlugins).toHaveLength(1)
    expect(discoveredPlugins[0].id).toBe('composed-kit')

    // 4. Unpacked runtime relocation (`relocateServer`) properly locates `_modules/sub-mcp/scripts/index.js`
    //    and isolated `_modules/sub-mcp/package.json` without false missing-dependency errors.
    const composedPlugin = discoveredPlugins[0]
    const mcpComponent = composedPlugin.components?.find(
      (c) => c.kind === 'mcp' && c.id === 'sub-service',
    )
    expect(mcpComponent).toBeDefined()
    const relocated = relocateServer(
      composedPlugin,
      mcpComponent!,
      '/opt/runtime/composed-kit',
    )
    expect(relocated.config?.args).toEqual([
      '/opt/runtime/composed-kit/.agentweave-launch.cjs',
      '_modules/sub-mcp',
      'node',
      '/opt/runtime/composed-kit/_modules/sub-mcp/scripts/index.js',
    ])

    // 5. Management CLI `agentweave update --override --json`
    const updateLogs: unknown[] = []
    await handleUpdateCommand(
      [hostRepo],
      mockCliCtx(
        ['--root', awHome, '--override', `acme/sub-mcp=${subMcp}`, '--json'],
        updateLogs,
      ),
    )
    const updateRes = updateLogs[0] as {
      items: Array<Record<string, unknown>>
    }
    expect(updateRes.items).toHaveLength(1)
    expect(updateRes.items[0]).toMatchObject({
      source: 'acme/sub-mcp',
      channel: 'local',
      version: '1.2.0',
    })

    // Ensure standalone sub-repo still builds cleanly on its own.
    const subManifest = await buildPluginProject({
      from: subMcp,
      outDir: 'dist',
    })
    expect(subManifest.pluginName).toBe('sub-mcp')
    const subPacked = await packBuildArtifacts({
      from: join(subMcp, 'dist'),
      outFile: join(subMcp, RELEASE_BUNDLE_FILE),
    })
    expect(subPacked.files).toBeGreaterThan(0)
  })
})
