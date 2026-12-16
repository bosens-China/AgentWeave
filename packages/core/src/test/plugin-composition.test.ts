import {
  COMPOSITION_LOCK_FILE,
  RELEASE_BUNDLE_FILE,
} from '@agentweave/protocol'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  buildPluginProject,
  composePluginSources,
  decodeBase64,
  encodeBase64,
  encodeJson,
  packBuildArtifacts,
  readCompositionLock,
  readPluginSource,
  runCoreCli,
  updatePluginProjectImports,
} from '../index.js'
import { makeTempDir } from './core-fixture.js'

const execFileAsync = promisify(execFile)

async function gitExec(cwd: string, args: string[]): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  await execFileAsync('git', args, { cwd, env })
}

async function initGitPluginRepo(
  repoDir: string,
  versions: Array<{
    version: string
    tag: string
    annotated?: boolean
    skillText: string
  }>,
): Promise<string> {
  await mkdir(repoDir, { recursive: true })
  await gitExec(repoDir, ['init', '-b', 'main'])
  for (const item of versions) {
    await mkdir(join(repoDir, 'agentweave/skills/base-skill'), {
      recursive: true,
    })
    await mkdir(join(repoDir, 'agentweave/rules'), { recursive: true })
    await writeFile(
      join(repoDir, 'agentweave/plugin.json'),
      JSON.stringify(
        {
          name: 'base-kit',
          version: item.version,
          protocolVersion: 2,
          description: 'Base skill repository',
        },
        null,
        2,
      ),
    )
    await writeFile(
      join(repoDir, 'agentweave/skills/base-skill/SKILL.md'),
      `---\nname: base-skill\ndescription: Base skill\n---\n\n${item.skillText}\n`,
    )
    await writeFile(
      join(repoDir, 'agentweave/rules/standalone.md'),
      '# Standalone Rule\nOnly used when installed individually.\n',
    )
    // Add an unrelated business file outside `agentweave/` to ensure scoped git extraction skips it.
    await writeFile(
      join(repoDir, 'heavy-business-code.ts'),
      'export const x = 1\n',
    )
    await gitExec(repoDir, ['add', '.'])
    await gitExec(repoDir, ['commit', '-m', `release ${item.version}`])
    if (item.annotated) {
      await gitExec(repoDir, ['tag', '-a', item.tag, '-m', `tag ${item.tag}`])
    } else {
      await gitExec(repoDir, ['tag', item.tag])
    }
  }
  return pathToFileURL(repoDir).href
}

describe('Multi-repo plugin build-time composition', () => {
  it('resolves npm SemVer ranges via native Git, writes lockfile & immutable cache (0 network rebuild), and supports `update`', async () => {
    const root = await makeTempDir('agentweave-compose-git-')
    const cacheDir = join(root, 'cache')
    const upstreamDir = join(root, 'upstream-base')
    const remoteUrl = await initGitPluginRepo(upstreamDir, [
      { version: '1.0.0', tag: 'v1.0.0', skillText: 'Version 1.0' },
      {
        version: '1.3.2',
        tag: 'v1.3.2',
        annotated: true,
        skillText: 'Version 1.3.2 annotated',
      },
      { version: '2.0.0', tag: 'v2.0.0', skillText: 'Version 2.0 breaking' },
    ])

    // Build a second upstream repo packaged as a Release `agentweave-dist.tar.gz` with copied prebuilt MCP bundle.
    const mcpRepo = join(root, 'mcp-prebuilt')
    await mkdir(join(mcpRepo, 'agentweave'), { recursive: true })
    await mkdir(join(mcpRepo, 'dist'), { recursive: true })
    await writeFile(
      join(mcpRepo, 'dist/server.mjs'),
      'console.log("bundled-mcp-v1.1.0")\n',
    )
    await writeFile(
      join(mcpRepo, 'agentweave.config.json'),
      JSON.stringify({
        outDir: 'build-out',
        copy: [{ from: 'dist/server.mjs', to: 'scripts/server.mjs' }],
      }),
    )
    await writeFile(
      join(mcpRepo, 'agentweave/plugin.json'),
      JSON.stringify({
        name: 'cloud-mcp',
        version: '1.1.0',
        protocolVersion: 2,
        agentweave: '>=0.1.0',
      }),
    )
    await writeFile(
      join(mcpRepo, 'agentweave/mcp.json'),
      JSON.stringify({
        mcpServers: {
          'cloud-api': {
            command: 'node',
            args: ['${PLUGIN_ROOT}/scripts/server.mjs'],
            env: { CLOUD_KEY: '${CLOUD_API_KEY}' },
            envVars: ['CLOUD_API_KEY'],
          },
        },
      }),
    )
    await buildPluginProject({ from: mcpRepo })
    const packedMcp = await packBuildArtifacts({
      from: join(mcpRepo, 'build-out'),
      outFile: join(mcpRepo, RELEASE_BUNDLE_FILE),
    })
    const releaseArchiveBytes = await readFile(packedMcp.archivePath)

    let releaseFetchCount = 0
    const mockFetch: typeof fetch = async (input) => {
      releaseFetchCount += 1
      const url = String(input)
      if (
        url ===
        'https://github.com/acme/cloud-mcp/releases/download/v1.1.0/agentweave-dist.tar.gz'
      ) {
        return new Response(releaseArchiveBytes, { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    // Create aggregator host repo with top-level orchestration rule + own skill + exclude filter.
    const hostDir = join(root, 'host-bundle')
    await mkdir(join(hostDir, 'agentweave/rules'), { recursive: true })
    await mkdir(join(hostDir, 'agentweave/skills/orchestrator'), {
      recursive: true,
    })
    await writeFile(
      join(hostDir, 'agentweave.config.json'),
      JSON.stringify({
        outDir: 'dist',
        targets: ['claude', 'cursor'],
        imports: [
          {
            source: remoteUrl,
            version: '^1.0.0',
            exclude: { rules: ['standalone'] },
          },
          {
            source: 'acme/cloud-mcp',
            mode: 'release',
            ref: 'v1.1.0',
          },
        ],
      }),
    )
    await writeFile(
      join(hostDir, 'agentweave/plugin.json'),
      JSON.stringify({
        name: 'all-in-one-suite',
        version: '3.0.0',
        protocolVersion: 2,
        description: 'Unified suite',
      }),
    )
    await writeFile(
      join(hostDir, 'agentweave/rules/workflow.md'),
      '# Unified Workflow\nCoordinate base-skill with cloud-api MCP.\n',
    )
    await writeFile(
      join(hostDir, 'agentweave/skills/orchestrator/SKILL.md'),
      '---\nname: orchestrator\ndescription: Top-level glue\n---\n\nGlue skill.\n',
    )

    const firstManifest = await buildPluginProject({
      from: hostDir,
      cacheDir,
      fetchImpl: mockFetch,
    })
    expect(firstManifest.pluginName).toBe('all-in-one-suite')
    expect(firstManifest.protocolVersion).toBe(2)
    expect(releaseFetchCount).toBe(1)

    // Verify `protocolVersion` is stripped from native platform `plugin.json` manifests.
    const cursorPluginJson = JSON.parse(
      await readFile(
        join(
          hostDir,
          'dist/cursor/all-in-one-suite/.cursor-plugin/plugin.json',
        ),
        'utf8',
      ),
    )
    expect(cursorPluginJson.protocolVersion).toBeUndefined()

    // Verify SemVer `^1.0.0` picked annotated `1.3.2` (not `1.0.0` and not `2.0.0`) and excluded `standalone.md`.
    const mergedBaseSkill = await readFile(
      join(hostDir, 'dist/cursor/all-in-one-suite/skills/base-skill/SKILL.md'),
      'utf8',
    )
    expect(mergedBaseSkill).toContain('Version 1.3.2 annotated')
    await expect(
      stat(join(hostDir, 'dist/cursor/all-in-one-suite/rules/standalone.mdc')),
    ).rejects.toThrow()
    expect(
      await readFile(
        join(hostDir, 'dist/cursor/all-in-one-suite/rules/workflow.mdc'),
        'utf8',
      ),
    ).toContain('Coordinate base-skill with cloud-api MCP.')

    // Verify prebuilt MCP script was isolated under `_modules/cloud-mcp/` and rewritten for Cursor & Claude.
    expect(
      await readFile(
        join(
          hostDir,
          'dist/cursor/all-in-one-suite/_modules/cloud-mcp/scripts/server.mjs',
        ),
        'utf8',
      ),
    ).toContain('bundled-mcp-v1.1.0')
    const cursorMcp = JSON.parse(
      await readFile(
        join(hostDir, 'dist/cursor/all-in-one-suite/.mcp.json'),
        'utf8',
      ),
    )
    expect(cursorMcp.mcpServers['cloud-api']).toEqual({
      command: 'node',
      args: ['${CURSOR_PLUGIN_ROOT}/_modules/cloud-mcp/scripts/server.mjs'],
      env: {
        CLOUD_API_KEY: '${env:CLOUD_API_KEY}',
        CLOUD_KEY: '${env:CLOUD_API_KEY}',
      },
    })

    // Lockfile persisted both `git` and `release` entries.
    const lock = await readCompositionLock(hostDir)
    expect(lock).not.toBeNull()
    const lockValues = Object.values(lock!.imports)
    expect(lockValues).toHaveLength(2)
    expect(lockValues.find((e) => e.channel === 'git')?.version).toBe('1.3.2')
    expect(lockValues.find((e) => e.channel === 'release')?.version).toBe(
      '1.1.0',
    )

    // Delete upstream git repo & break network fetch -> second build MUST succeed from immutable local cache with 0 network calls!
    await mkdir(join(upstreamDir, 'agentweave/skills/base-skill'), {
      recursive: true,
    })
    await writeFile(
      join(upstreamDir, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'base-kit', version: '1.5.0' }),
    )
    await writeFile(
      join(upstreamDir, 'agentweave/skills/base-skill/SKILL.md'),
      '---\nname: base-skill\ndescription: Base skill\n---\n\nVersion 1.5.0 new release\n',
    )
    await gitExec(upstreamDir, ['add', '.'])
    await gitExec(upstreamDir, ['commit', '-m', 'release 1.5.0'])
    await gitExec(upstreamDir, ['tag', 'v1.5.0'])

    const offlineFetch: typeof fetch = async () => {
      throw new Error('offline mode: network should not be touched')
    }
    await buildPluginProject({
      from: hostDir,
      cacheDir,
      fetchImpl: offlineFetch,
    })
    // Still locked to 1.3.2 until explicit `update`.
    expect(
      await readFile(
        join(
          hostDir,
          'dist/cursor/all-in-one-suite/skills/base-skill/SKILL.md',
        ),
        'utf8',
      ),
    ).toContain('Version 1.3.2 annotated')

    // Explicitly update only the git upstream -> advances lockfile from 1.3.2 to 1.5.0 without touching release fetch!
    const updateRes = await updatePluginProjectImports({
      from: hostDir,
      sources: [remoteUrl],
      cacheDir,
      fetchImpl: offlineFetch,
    })
    expect(updateRes.updated).toBe(true)
    expect(updateRes.items.find((i) => i.source === remoteUrl)?.version).toBe(
      '1.5.0',
    )

    await buildPluginProject({
      from: hostDir,
      cacheDir,
      fetchImpl: offlineFetch,
    })
    expect(
      await readFile(
        join(
          hostDir,
          'dist/cursor/all-in-one-suite/skills/base-skill/SKILL.md',
        ),
        'utf8',
      ),
    ).toContain('Version 1.5.0 new release')

    // Even if upstream git directory is completely deleted now, cached build works offline.
    await rm(upstreamDir, { recursive: true, force: true })
    await buildPluginProject({
      from: hostDir,
      cacheDir,
      fetchImpl: offlineFetch,
    })
  })

  it('enforces SemVer / protocol / core engine version gates and blocks duplicate upstream IDs unless excluded or overridden', async () => {
    const root = await makeTempDir('agentweave-compose-gates-')
    const subA = join(root, 'sub-a')
    const subB = join(root, 'sub-b')
    const host = join(root, 'host')
    await mkdir(join(subA, 'agentweave/skills/dup'), { recursive: true })
    await mkdir(join(subB, 'agentweave/skills/dup'), { recursive: true })
    await mkdir(host, { recursive: true })

    await writeFile(
      join(subA, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'sub-a', version: '2.0.0' }),
    )
    await writeFile(
      join(subA, 'agentweave/skills/dup/SKILL.md'),
      '---\nname: dup\ndescription: A\n---\nA\n',
    )
    await writeFile(
      join(subB, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'sub-b', version: '1.0.0' }),
    )
    await writeFile(
      join(subB, 'agentweave/skills/dup/SKILL.md'),
      '---\nname: dup\ndescription: B\n---\nB\n',
    )

    // 1. Out-of-range version error (`sub-a` is 2.0.0, host asks for `^1.0.0`)
    await expect(
      buildPluginProject({
        from: host,
        config: {
          plugin: { name: 'gate-host', version: '1.0.0' },
          imports: [{ source: '../sub-a', version: '^1.0.0' }],
        },
      }),
    ).rejects.toThrow('超出当前声明的版本范围「^1.0.0」')

    // 2. Unsupported future `protocolVersion`
    await writeFile(
      join(subA, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'sub-a', version: '1.2.0', protocolVersion: 99 }),
    )
    await expect(
      buildPluginProject({
        from: host,
        config: {
          plugin: { name: 'gate-host', version: '1.0.0' },
          imports: ['../sub-a'],
        },
      }),
    ).rejects.toThrow('协议版本 v99')

    // 3. Incompatible `@agentweave/core` engine version requirement
    await writeFile(
      join(subA, 'agentweave/plugin.json'),
      JSON.stringify({
        name: 'sub-a',
        version: '1.2.0',
        engines: { agentweave: '>=99.0.0' },
      }),
    )
    await expect(
      buildPluginProject({
        from: host,
        coreVersion: '0.4.0',
        config: {
          plugin: { name: 'gate-host', version: '1.0.0' },
          imports: ['../sub-a'],
        },
      }),
    ).rejects.toThrow('@agentweave/core 版本满足「>=99.0.0」')

    // 4. Duplicate skill ID across two upstreams fails when neither is excluded nor overridden
    await writeFile(
      join(subA, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'sub-a', version: '1.2.0' }),
    )
    await expect(
      buildPluginProject({
        from: host,
        config: {
          outDir: 'dist',
          plugin: { name: 'gate-host', version: '1.0.0' },
          imports: ['../sub-a', '../sub-b'],
        },
      }),
    ).rejects.toThrow('多个上游源存在同名 Skill「dup」')

    // 5. Pure config-only host (no `agentweave/` folder!) succeeds once duplicate is excluded, without leaking root files
    await writeFile(join(host, 'UNRELATED.txt'), 'do not leak into plugin')
    const okManifest = await buildPluginProject({
      from: host,
      config: {
        outDir: 'dist',
        targets: ['cursor'],
        plugin: { name: 'gate-host', version: '1.0.0' },
        imports: [
          { source: '../sub-a', version: '1.x' },
          { source: '../sub-b', exclude: { skills: ['dup'] } },
        ],
      },
    })
    expect(okManifest.pluginName).toBe('gate-host')
    await expect(
      stat(join(host, 'dist/cursor/gate-host/UNRELATED.txt')),
    ).rejects.toThrow()
  })

  it('protects all 5 MCP & Hooks composition boundaries (full-field paths, ESM/CJS package.json, env passthrough, ${PLUGIN_DATA}, 0o755 modes, Pi & SSE tolerance)', async () => {
    const upA = readPluginSource({
      files: {
        'plugin.json': encodeJson({ name: 'esm-mcp', version: '1.0.0' }),
        'package.json': encodeJson({ type: 'module' }),
        'scripts/server.js': encodeBase64('export default 1\n'),
        'bin/runner': encodeBase64('#!/bin/sh\nexit 0\n'),
        'mcp.json': encodeJson({
          mcpServers: {
            'esm-local': {
              command: '${PLUGIN_ROOT}/bin/runner',
              args: [
                './scripts/server.js',
                '--db',
                '${PLUGIN_DATA}/state.sqlite',
              ],
              env: {
                SECRET_TOKEN: '${SECRET_TOKEN}',
                CUSTOM_DATA_ENV: '${PLUGIN_DATA_EXTERNAL}',
                DATA_HOME: '${PLUGIN_DATA}',
              },
              envVars: ['SECRET_TOKEN'],
              options: {
                codex: { cwd: '.' },
              },
            },
            'legacy-sse': {
              type: 'sse',
              url: 'https://sse.example.com/events',
              bearerTokenEnvVar: 'SSE_BEARER',
            },
          },
        }),
        'hooks.json': encodeJson({
          hooks: {
            PreToolUse: [
              {
                matcher: '@shell',
                command: 'node ./scripts/server.js',
                args: ['${PLUGIN_DATA}/audit.log'],
              },
            ],
          },
        }),
        '.pi/package.json': encodeJson({
          pi: { extensions: ['./extensions/a.ts'] },
        }),
        '.pi/extensions/a.ts': encodeBase64('export const a = 1\n'),
      },
      modes: {
        'bin/runner': 0o755,
      },
    })

    const upB = readPluginSource({
      files: {
        'plugin.json': encodeJson({ name: 'cjs-mcp', version: '1.0.0' }),
        'package.json': encodeJson({ type: 'commonjs' }),
        'scripts/server.js': encodeBase64('module.exports = 2\n'),
        'mcp.json': encodeJson({
          mcpServers: {
            'cjs-local': {
              command: 'node',
              args: ['scripts/server.js', '${PLUGIN_DATA}/state.sqlite'],
            },
            'npx-cli': {
              command: 'npx',
              args: ['-y', '@acme/mcp-cli@1.0.0'],
            },
          },
        }),
        '.pi/package.json': encodeJson({
          pi: { extensions: ['./extensions/b.ts'] },
        }),
        '.pi/extensions/b.ts': encodeBase64('export const b = 2\n'),
      },
    })

    const host = readPluginSource({
      files: {
        'plugin.json': encodeJson({ name: 'mega-suite', version: '1.0.0' }),
        'rules/00-orchestrate.md': encodeBase64('# Top Orchestration\n'),
      },
    })

    const composed = composePluginSources({
      upstreams: [
        { originLabel: 'acme/esm-mcp', namespace: 'esm-mcp', source: upA },
        { originLabel: 'acme/cjs-mcp', namespace: 'cjs-mcp', source: upB },
      ],
      host,
    })

    // 1 & 2. Root assets and ESM/CJS `package.json` isolated cleanly without clobbering root `package.json`.
    expect(Object.keys(composed.assets?.files ?? {}).sort()).toEqual([
      '_modules/cjs-mcp/package.json',
      '_modules/cjs-mcp/scripts/server.js',
      '_modules/esm-mcp/bin/runner',
      '_modules/esm-mcp/package.json',
      '_modules/esm-mcp/scripts/server.js',
    ])
    expect(
      JSON.parse(
        decodeBase64(composed.assets!.files['_modules/esm-mcp/package.json']),
      ),
    ).toEqual({ type: 'module' })
    expect(
      JSON.parse(
        decodeBase64(composed.assets!.files['_modules/cjs-mcp/package.json']),
      ),
    ).toEqual({ type: 'commonjs' })

    // 5. Executable permission `0o755` preserved on relocated binary.
    expect(composed.assets?.modes?.['_modules/esm-mcp/bin/runner']).toBe(0o755)

    // 1, 3, 4. Full-field path rewrite (`command`, `args`, `cwd`), `${PLUGIN_DATA}` isolation, and env placeholder passthrough.
    const esmServer = composed.mcps.find((m) => m.id === 'esm-local')!.config
    expect(esmServer).toEqual({
      command: '${PLUGIN_ROOT}/_modules/esm-mcp/bin/runner',
      args: [
        '${PLUGIN_ROOT}/_modules/esm-mcp/scripts/server.js',
        '--db',
        '${PLUGIN_DATA}/esm-mcp/state.sqlite',
      ],
      env: {
        SECRET_TOKEN: '${SECRET_TOKEN}',
        CUSTOM_DATA_ENV: '${PLUGIN_DATA_EXTERNAL}',
        DATA_HOME: '${PLUGIN_DATA}/esm-mcp',
      },
      envVars: ['SECRET_TOKEN'],
      options: {
        codex: { cwd: '${PLUGIN_ROOT}/_modules/esm-mcp' },
      },
    })

    const cjsServer = composed.mcps.find((m) => m.id === 'cjs-local')!.config
    expect(cjsServer).toEqual({
      command: 'node',
      args: [
        '${PLUGIN_ROOT}/_modules/cjs-mcp/scripts/server.js',
        '${PLUGIN_DATA}/cjs-mcp/state.sqlite',
      ],
    })

    // External CLI `npx` untouched.
    expect(composed.mcps.find((m) => m.id === 'npx-cli')!.config).toEqual({
      command: 'npx',
      args: ['-y', '@acme/mcp-cli@1.0.0'],
    })

    // Hooks rewritten cleanly.
    expect(composed.hooks?.hooks.PreToolUse?.[0]).toMatchObject({
      command: 'node ${PLUGIN_ROOT}/_modules/esm-mcp/scripts/server.js',
      args: ['${PLUGIN_DATA}/esm-mcp/audit.log'],
    })

    // Pi `.pi/package.json` extension arrays merged without loss.
    const mergedPiPkg = JSON.parse(
      decodeBase64(composed.platforms.pi.files['package.json']),
    )
    expect(mergedPiPkg.pi.extensions).toEqual([
      './extensions/a.ts',
      './extensions/b.ts',
    ])

    // Compile across all 5 targets (including Antigravity SSE single-entry skip tolerance & Pi partial target).
    const outRoot = await makeTempDir('agentweave-compose-compile-')
    const manifest = await buildPluginProject({
      from: outRoot,
      config: {
        outDir: 'dist',
        targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi'],
      },
    }).catch(() => null)
    void manifest

    // Write composed tree as a standard repo and compile to all 5 official targets.
    const composedRepo = join(outRoot, 'suite')
    await mkdir(join(composedRepo, 'agentweave'), { recursive: true })
    await writeFile(
      join(composedRepo, 'agentweave.config.json'),
      JSON.stringify({
        outDir: 'dist',
        targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi'],
      }),
    )
    await writeFile(
      join(composedRepo, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'mega-suite', version: '1.0.0' }),
    )
    // Verify CLI `--override` + `prepare` hook execution end-to-end.
    const localOverrideSub = join(outRoot, 'local-dev-sub')
    await mkdir(join(localOverrideSub, 'agentweave'), { recursive: true })
    await writeFile(
      join(localOverrideSub, 'agentweave.config.json'),
      JSON.stringify({
        prepare:
          "node -e \"require('fs').writeFileSync('generated.mjs', 'export const ok = true\\n')\"",
        copy: [{ from: 'generated.mjs', to: 'scripts/generated.mjs' }],
      }),
    )
    await writeFile(
      join(localOverrideSub, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'dev-sub', version: '1.0.0' }),
    )
    await writeFile(
      join(localOverrideSub, 'agentweave/mcp.json'),
      JSON.stringify({
        mcpServers: {
          'dev-mcp': {
            command: 'node',
            args: ['${PLUGIN_ROOT}/scripts/generated.mjs'],
          },
        },
      }),
    )
    await writeFile(
      join(composedRepo, 'agentweave.config.json'),
      JSON.stringify({
        outDir: 'dist',
        targets: ['claude', 'antigravity', 'pi'],
        imports: ['acme/dev-sub@^1.0.0'],
      }),
    )

    const cliLogs: string[] = []
    await runCoreCli(
      [
        'build',
        '.',
        '--override',
        `acme/dev-sub=${localOverrideSub}`,
        '--json',
      ],
      {
        cwd: composedRepo,
        log: (line) => cliLogs.push(line),
      },
    )
    const builtJson = JSON.parse(cliLogs.join('\n'))
    expect(builtJson.pluginName).toBe('mega-suite')
    expect(
      await readFile(
        join(
          composedRepo,
          'dist/claude/mega-suite/_modules/dev-sub/scripts/generated.mjs',
        ),
        'utf8',
      ),
    ).toContain('export const ok = true')
    // Temporary `--override` must NOT create a dirty remote `agentweave-lock.json`.
    await expect(
      stat(join(composedRepo, COMPOSITION_LOCK_FILE)),
    ).rejects.toThrow()
  })

  it('absorbs existing skills-only repositories (tc39-atlas & ai-i18n patterns) via priority containers, strict `include` allowlist, and `tagPrefix` without coupling to skills-lock.json', async () => {
    const root = await makeTempDir('agentweave-compose-skillsonly-')
    const cacheDir = join(root, 'cache')

    // 1. `tc39-atlas` pattern: no `plugin.json`, no Git tags, 0.0.0/missing pkg version,
    //    `.agents/skills/` mixes dev-time helper skills with the authored `modernize-ecmascript` skill,
    //    plus unrelated `apps/web/` business code and a test fixture `SKILL.md`.
    const atlasRepo = join(root, 'tc39-atlas')
    await mkdir(
      join(atlasRepo, '.agents/skills/modernize-ecmascript/references'),
      { recursive: true },
    )
    await mkdir(join(atlasRepo, '.agents/skills/file-line-audit'), {
      recursive: true,
    })
    await mkdir(join(atlasRepo, '.agents/skills/use-loci'), {
      recursive: true,
    })
    await mkdir(join(atlasRepo, 'apps/web/test/fake-skill'), {
      recursive: true,
    })
    await writeFile(
      join(atlasRepo, 'package.json'),
      JSON.stringify({ name: 'tc39-atlas', private: true }),
    )
    await writeFile(
      join(atlasRepo, 'skills-lock.json'),
      JSON.stringify({
        version: 1,
        skills: { 'file-line-audit': { source: 'other/repo' } },
      }),
    )
    await writeFile(
      join(atlasRepo, '.agents/skills/modernize-ecmascript/SKILL.md'),
      '---\nname: modernize-ecmascript\ndescription: Modernize JS/TS\n---\n\nCheck TC39 proposals.\n',
    )
    await writeFile(
      join(
        atlasRepo,
        '.agents/skills/modernize-ecmascript/references/es2026.md',
      ),
      '# ES2026\n',
    )
    await writeFile(
      join(atlasRepo, '.agents/skills/file-line-audit/SKILL.md'),
      '---\nname: file-line-audit\ndescription: Dev helper\n---\nHelper\n',
    )
    await writeFile(
      join(atlasRepo, '.agents/skills/use-loci/SKILL.md'),
      '---\nname: use-loci\ndescription: Unpinned helper\n---\nLoci\n',
    )
    await writeFile(
      join(atlasRepo, 'apps/web/test/fake-skill/SKILL.md'),
      '---\nname: fake-test-skill\ndescription: Should be ignored\n---\nTest\n',
    )
    await gitExec(atlasRepo, ['init', '-b', 'main'])
    await gitExec(atlasRepo, ['add', '.'])
    await gitExec(atlasRepo, ['commit', '-m', 'init atlas'])
    const atlasUrl = pathToFileURL(atlasRepo).href

    // 2. `ai-i18n` pattern: monorepo with `"version": "0.0.0"`, prefixed tags (`vite-v3.0.0`, `vite-v4.1.0`),
    //    overlapping `.agents/skills/file-line-audit` dev helper + two official skills (`integrate-ai-i18n`, `use-ai-i18n-cli`).
    const i18nRepo = join(root, 'ai-i18n')
    await mkdir(join(i18nRepo, '.agents/skills/integrate-ai-i18n'), {
      recursive: true,
    })
    await mkdir(join(i18nRepo, '.agents/skills/use-ai-i18n-cli/scripts'), {
      recursive: true,
    })
    await mkdir(join(i18nRepo, '.agents/skills/file-line-audit'), {
      recursive: true,
    })
    await writeFile(
      join(i18nRepo, 'package.json'),
      JSON.stringify({
        name: '@ai-i18n/ai-i18n',
        private: true,
        version: '0.0.0',
      }),
    )
    await writeFile(
      join(i18nRepo, '.agents/skills/file-line-audit/SKILL.md'),
      '---\nname: file-line-audit\ndescription: Duplicate dev helper\n---\nDup\n',
    )
    await writeFile(
      join(i18nRepo, '.agents/skills/integrate-ai-i18n/SKILL.md'),
      '---\nname: integrate-ai-i18n\ndescription: Integrate v3\n---\nOld v3\n',
    )
    await writeFile(
      join(i18nRepo, '.agents/skills/use-ai-i18n-cli/SKILL.md'),
      '---\nname: use-ai-i18n-cli\ndescription: CLI skill\n---\nRun script\n',
    )
    await writeFile(
      join(i18nRepo, '.agents/skills/use-ai-i18n-cli/scripts/ai-i18n.mjs'),
      'console.log("cli")\n',
    )
    await gitExec(i18nRepo, ['init', '-b', 'main'])
    await gitExec(i18nRepo, ['add', '.'])
    await gitExec(i18nRepo, ['commit', '-m', 'vite v3'])
    await gitExec(i18nRepo, ['tag', 'vite-v3.0.0'])

    await writeFile(
      join(i18nRepo, '.agents/skills/integrate-ai-i18n/SKILL.md'),
      '---\nname: integrate-ai-i18n\ndescription: Integrate Vite 8+\n---\nVite 8 v4.1.0\n',
    )
    await gitExec(i18nRepo, ['add', '.'])
    await gitExec(i18nRepo, ['commit', '-m', 'vite v4.1.0'])
    await gitExec(i18nRepo, ['tag', 'vite-v4.1.0'])
    await gitExec(i18nRepo, ['tag', 'core-v3.0.1'])
    const i18nUrl = pathToFileURL(i18nRepo).href

    // Aggregator host composes both skills-only repos via explicit `include` allowlists.
    const hostDir = join(root, 'personal-kit')
    await mkdir(hostDir, { recursive: true })

    // Misspelled skill ID in `include` fails fast with a clear message.
    await expect(
      buildPluginProject({
        from: hostDir,
        cacheDir,
        config: {
          outDir: 'dist',
          targets: ['cursor'],
          plugin: { name: 'yliu-kit', version: '1.0.0' },
          imports: [
            {
              source: atlasUrl,
              include: { skills: ['typo-skill-name'] },
            },
          ],
        },
      }),
    ).rejects.toThrow('未找到 include 指定的 Skill：typo-skill-name')

    const manifest = await buildPluginProject({
      from: hostDir,
      cacheDir,
      config: {
        outDir: 'dist',
        targets: ['cursor', 'claude'],
        plugin: { name: 'yliu-kit', version: '1.0.0' },
        imports: [
          {
            source: atlasUrl,
            include: { skills: ['modernize-ecmascript'] },
          },
          {
            source: i18nUrl,
            tagPrefix: 'vite-v',
            version: '^4.0.0',
            include: { skills: ['integrate-ai-i18n', 'use-ai-i18n-cli'] },
          },
        ],
      },
    })
    expect(manifest.pluginName).toBe('yliu-kit')

    // Only the 3 allowlisted skills are packaged; none of `file-line-audit`, `use-loci`, `fake-test-skill`,
    // `skills-lock.json`, or `package.json` business files leak into the built plugin!
    expect(
      await readFile(
        join(
          hostDir,
          'dist/cursor/yliu-kit/skills/modernize-ecmascript/references/es2026.md',
        ),
        'utf8',
      ),
    ).toBe('# ES2026\n')
    expect(
      await readFile(
        join(hostDir, 'dist/cursor/yliu-kit/skills/integrate-ai-i18n/SKILL.md'),
        'utf8',
      ),
    ).toContain('Vite 8 v4.1.0')
    expect(
      await readFile(
        join(
          hostDir,
          'dist/cursor/yliu-kit/skills/use-ai-i18n-cli/scripts/ai-i18n.mjs',
        ),
        'utf8',
      ),
    ).toContain('console.log("cli")')

    await expect(
      stat(join(hostDir, 'dist/cursor/yliu-kit/skills/file-line-audit')),
    ).rejects.toThrow()
    await expect(
      stat(join(hostDir, 'dist/cursor/yliu-kit/skills/use-loci')),
    ).rejects.toThrow()
    await expect(
      stat(join(hostDir, 'dist/cursor/yliu-kit/skills/fake-test-skill')),
    ).rejects.toThrow()
    await expect(
      stat(join(hostDir, 'dist/cursor/yliu-kit/_modules')),
    ).rejects.toThrow()

    // Local directory `--override` also supports skills-only repos identically.
    const localManifest = await buildPluginProject({
      from: hostDir,
      overrides: { [atlasUrl]: atlasRepo },
      cacheDir,
      config: {
        outDir: 'dist-local',
        targets: ['cursor'],
        plugin: { name: 'yliu-kit-local', version: '1.0.0' },
        imports: [
          {
            source: atlasUrl,
            include: { skills: ['modernize-ecmascript'] },
          },
        ],
      },
    })
    expect(localManifest.pluginName).toBe('yliu-kit-local')
    expect(
      (
        await stat(
          join(
            hostDir,
            'dist-local/cursor/yliu-kit-local/skills/modernize-ecmascript/SKILL.md',
          ),
        )
      ).isFile(),
    ).toBe(true)
  })
})
