import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  detectCrossOsMcpPath,
  scanTreeForHostSpecificMcpPaths,
} from '../adapters/mcp/mcp-compat.js'
import { runCli as executeCli } from '../cli-runner.js'
import { expandGithubShorthand } from '../commands/remote-format.js'
import {
  buildAutostartPath,
  buildLinuxSystemdUnit,
  buildMacosLaunchdPlist,
  buildWatchArgs,
  buildWindowsVbsLauncher,
  detectVolatileNodeHint,
  resolveAutostartPaths,
} from '../remote/autostart-templates.js'
import {
  createAdaptivePollSchedule,
  createDaemonBackoff,
  DEFAULT_NETWORK_RETRY_DELAYS_MS,
  isTransientNetworkError,
} from '../remote/daemon-backoff.js'
import { FS_DEBOUNCE_MS, runRemoteWatchDaemon } from '../remote/daemon.js'
import { runGit } from '../remote/git-client.js'
import { canonicalRemoteUrl, runRemoteInit } from '../remote/remote-init.js'
import type { RemoteService } from '../remote/remote-service.js'
import {
  isScreenLocked,
  parseLinuxLockOutput,
  parseMacosLockOutput,
  parseWindowsLockOutput,
} from '../remote/screen-lock.js'
import {
  readRemoteRuntimeState,
  requestDaemonStop,
  updateRemoteRuntimeState,
} from '../remote/remote-state.js'
import { detectInstallMethod } from '../service/self-update-detect.js'
import { installFixtureAgents } from './installed-fixture.js'

const tempDirs: string[] = []

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function createBareRemote() {
  const bareDir = await makeTempDir('agentweave-bare-hardening-')
  await runGit(['init', '--bare', '-b', 'main'], { cwd: bareDir }).catch(
    async () => {
      await runGit(['init', '--bare'], { cwd: bareDir })
      await runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], {
        cwd: bareDir,
      })
    },
  )
  return bareDir
}

async function createDevice(name: string) {
  const home = await makeTempDir(`agentweave-${name}-`)
  await installFixtureAgents(home, 'cursor', 'codex')
  const root = join(home, 'AgentWeave')
  const store = join(root, 'store')

  async function runCli(args: string[]) {
    const prevNotify = process.env.AGENTWEAVE_DISABLE_NOTIFY
    const prevAutostart = process.env.AGENTWEAVE_SKIP_OS_AUTOSTART
    process.env.AGENTWEAVE_DISABLE_NOTIFY = '1'
    process.env.AGENTWEAVE_SKIP_OS_AUTOSTART = '1'
    process.exitCode = undefined
    const output: string[] = []
    try {
      await executeCli({
        args: ['--root', root, ...args],
        home,
        isTTY: false,
        write: (line) => output.push(line),
      })
      return { text: output.join('\n'), exitCode: process.exitCode ?? 0 }
    } finally {
      process.exitCode = undefined
      if (prevNotify === undefined) delete process.env.AGENTWEAVE_DISABLE_NOTIFY
      else process.env.AGENTWEAVE_DISABLE_NOTIFY = prevNotify
      if (prevAutostart === undefined)
        delete process.env.AGENTWEAVE_SKIP_OS_AUTOSTART
      else process.env.AGENTWEAVE_SKIP_OS_AUTOSTART = prevAutostart
    }
  }

  async function writeSkill(id: string, body: string) {
    const dir = join(store, 'skills', id)
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'SKILL.md'),
      `---\nname: ${id}\n---\n\n${body}\n`,
      'utf8',
    )
  }

  async function writeMcp(servers: Record<string, unknown>) {
    await mkdir(store, { recursive: true })
    await writeFile(
      join(store, 'mcp.json'),
      `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`,
      'utf8',
    )
  }

  return { home, root, store, runCli, writeSkill, writeMcp }
}

async function exists(path: string) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      }),
    ),
  )
})

describe('remote sync hardening', () => {
  test('captures PATH with fallbacks in macOS launchd and Linux systemd configs and detects volatile node paths', () => {
    const envPath = buildAutostartPath({
      currentPath: '/custom/bin:/opt/homebrew/bin:/custom/bin',
      home: '/Users/alice',
      platform: 'darwin',
    })
    expect(envPath.startsWith('/custom/bin:/opt/homebrew/bin:')).toBe(true)
    expect(envPath).toContain('/Users/alice/.local/bin')
    expect(envPath.split(':').filter((p) => p === '/custom/bin')).toHaveLength(
      1,
    )

    const watchArgs = buildWatchArgs('/Users/alice/AgentWeave', 90)
    const plist = buildMacosLaunchdPlist({
      nodePath: '/opt/homebrew/bin/node',
      cliPath: '/opt/homebrew/lib/node_modules/@agentweave/cli/dist/cli.mjs',
      watchArgs,
      logPath: '/Users/alice/AgentWeave/remote.log',
      envPath,
      agentweaveHome: '/Users/alice/CustomWeave',
    })
    expect(plist).toContain('<key>EnvironmentVariables</key>')
    expect(plist).toContain('<key>PATH</key>')
    expect(plist).toContain('/opt/homebrew/bin')
    expect(plist).toContain('<key>AGENTWEAVE_HOME</key>')

    const unit = buildLinuxSystemdUnit({
      nodePath: '/usr/bin/node',
      cliPath: '/usr/lib/cli.mjs',
      watchArgs,
      envPath: '/home/alice/.local/bin:/usr/bin',
    })
    expect(unit).toContain('Environment="PATH=/home/alice/.local/bin:/usr/bin"')

    expect(
      detectVolatileNodeHint(
        '/Users/alice/.nvm/versions/node/v22.14.0/bin/node',
      ),
    ).toBeDefined()
    expect(
      detectVolatileNodeHint(
        '/Users/alice/.local/share/fnm/node-versions/v22/bin/node',
      ),
    ).toBeDefined()
    expect(detectVolatileNodeHint('/opt/homebrew/bin/node')).toBeUndefined()
  })

  test('enforces single-repo binding guard and validates remote config + autostart interval persistence', async () => {
    const bare1 = await createBareRemote()
    const bare2 = await createBareRemote()
    const dev = await createDevice('single-repo')
    await dev.writeSkill('alpha', 'Alpha')

    await dev.runCli(['remote', 'init', bare1, '--apply', '--yes'])

    // Previewing the same repo reports already-linked
    const samePreview = JSON.parse(
      (await dev.runCli(['remote', 'init', bare1, '--json'])).text,
    )
    expect(samePreview.mode).toBe('already-linked')

    // Re-applying or binding a second repo fails cleanly
    await expect(
      dev.runCli(['remote', 'init', bare1, '--apply', '--yes']),
    ).rejects.toThrow(/disconnect/u)
    await expect(
      dev.runCli(['remote', 'init', bare2, '--json']),
    ).rejects.toThrow(/一次仅支持绑定一个仓库/u)

    // remote config updates settings and rejects invalid intervals / conflicting flags
    const updated = JSON.parse(
      (
        await dev.runCli([
          'remote',
          'config',
          '--interval',
          '180',
          '--no-notify',
          '--no-auto-push',
          '--json',
        ])
      ).text,
    )
    expect(updated.changed).toBe(true)
    expect(updated.config).toMatchObject({
      pollIntervalSec: 180,
      notify: false,
      autoPush: false,
    })

    for (const bad of ['-1', '0', '14', '999999', '15.5', 'abc']) {
      await expect(
        dev.runCli(['remote', 'config', '--interval', bad]),
      ).rejects.toThrow(/15 ~ 86400/u)
    }
    await expect(
      dev.runCli(['remote', 'config', '--notify', '--no-notify']),
    ).rejects.toThrow(/参数冲突/u)

    // remote config --allow-secrets / --no-allow-secrets persists and rejects conflicting pairs
    const allowOn = JSON.parse(
      (await dev.runCli(['remote', 'config', '--allow-secrets', '--json']))
        .text,
    )
    expect(allowOn.changed).toBe(true)
    expect(allowOn.config.allowSecrets).toBe(true)

    const allowOff = JSON.parse(
      (await dev.runCli(['remote', 'config', '--no-allow-secrets', '--json']))
        .text,
    )
    expect(allowOff.changed).toBe(true)
    expect(allowOff.config.allowSecrets).toBeUndefined()

    await expect(
      dev.runCli(['remote', 'config', '--allow-secrets', '--no-allow-secrets']),
    ).rejects.toThrow(/参数冲突/u)

    // autostart enable --interval persists interval into settings
    await dev.runCli([
      'remote',
      'autostart',
      'enable',
      '--interval',
      '240',
      '--json',
    ])
    const status = JSON.parse(
      (await dev.runCli(['remote', 'status', '--json'])).text,
    )
    expect(status.config.pollIntervalSec).toBe(240)
  }, 25_000)

  test('skips foreign-OS absolute MCP paths safely during sync while still syncing healthy MCPs', async () => {
    expect(
      detectCrossOsMcpPath(
        {
          kind: 'mcp',
          id: 'win-only',
          config: { command: 'C:\\Tools\\mcp.exe' },
        },
        'darwin',
      ),
    ).toBeDefined()
    expect(
      detectCrossOsMcpPath(
        {
          kind: 'mcp',
          id: 'mac-only',
          config: { command: '/opt/homebrew/bin/node', args: ['s.js'] },
        },
        'win32',
      ),
    ).toBeDefined()
    // Must not falsely flag Windows /c switches or portable commands
    expect(
      detectCrossOsMcpPath(
        {
          kind: 'mcp',
          id: 'cmd-wrapper',
          config: { command: 'cmd.exe', args: ['/c', 'npx', '-y', 'foo'] },
        },
        'win32',
      ),
    ).toBeUndefined()
    expect(
      detectCrossOsMcpPath(
        {
          kind: 'mcp',
          id: 'portable',
          config: { command: 'npx', args: ['-y', '@scope/mcp'] },
        },
        process.platform,
      ),
    ).toBeUndefined()

    const bare = await createBareRemote()
    const a = await createDevice('cross-a')
    const b = await createDevice('cross-b')
    const foreignCmd =
      process.platform === 'win32'
        ? '/opt/homebrew/bin/custom-mcp'
        : 'C:\\Tools\\win-only-mcp.exe'

    await a.writeMcp({
      healthy: { command: 'npx', args: ['-y', '@example/mcp'] },
      incompatible: { command: foreignCmd, args: ['--stdio'] },
    })
    const initA = JSON.parse(
      (await a.runCli(['remote', 'init', bare, '--apply', '--yes', '--json']))
        .text,
    )
    expect(initA.pushed).toBe(true)

    const initB = JSON.parse(
      (await b.runCli(['remote', 'init', bare, '--apply', '--yes', '--json']))
        .text,
    )
    expect(
      initB.distributed.warnings?.some((w: string) =>
        w.includes('incompatible'),
      ),
    ).toBe(true)
    const cursorMcp = JSON.parse(
      await readFile(join(b.home, '.cursor', 'mcp.json'), 'utf8'),
    )
    expect(cursorMcp.mcpServers.healthy).toBeDefined()
    expect(cursorMcp.mcpServers.incompatible).toBeUndefined()
  }, 25_000)

  test('prunes newly policy-excluded resources on peer device during remote pull without touching untracked items', async () => {
    const bare = await createBareRemote()
    const a = await createDevice('policy-a')
    const b = await createDevice('policy-b')

    await a.writeMcp({
      docs: { command: 'npx', args: ['-y', '@example/docs-mcp'] },
    })
    await a.writeSkill('shared-tool', 'Shared skill')
    await a.runCli(['remote', 'init', bare, '--apply', '--yes'])

    await b.runCli(['remote', 'init', bare, '--apply', '--yes'])
    // Add an untracked local skill on B to ensure policy prune never touches it
    const untrackedDir = join(b.home, '.cursor', 'skills', 'untracked-local')
    await mkdir(untrackedDir, { recursive: true })
    await writeFile(
      join(untrackedDir, 'SKILL.md'),
      '---\nname: untracked-local\n---\n',
      'utf8',
    )

    // Verify docs MCP and shared-tool skill are initially distributed on B
    const beforeCursorMcp = JSON.parse(
      await readFile(join(b.home, '.cursor', 'mcp.json'), 'utf8'),
    )
    expect(beforeCursorMcp.mcpServers.docs).toBeDefined()
    expect(
      await exists(
        join(b.home, '.agents', 'skills', 'shared-tool', 'SKILL.md'),
      ),
    ).toBe(true)

    // Device A excludes mcp:docs and skill:shared-tool on cursor -> auto-pushes
    await a.runCli([
      'policy',
      'exclude',
      'cursor',
      'mcp:docs',
      'skill:shared-tool',
    ])

    // Device B pulls: cursor's mcp:docs is pruned, shared-tool moves out of ~/.agents/skills into codex private dir, untracked stays
    const pullB = JSON.parse(
      (await b.runCli(['remote', 'pull', '--json'])).text,
    )
    expect(pullB.status).toBe('pulled')
    expect(pullB.prunedCount).toBeGreaterThanOrEqual(2)

    const afterCursorMcp = JSON.parse(
      await readFile(join(b.home, '.cursor', 'mcp.json'), 'utf8'),
    )
    expect(afterCursorMcp.mcpServers?.docs).toBeUndefined()
    expect(await exists(join(b.home, '.agents', 'skills', 'shared-tool'))).toBe(
      false,
    )
    expect(
      await exists(join(b.home, '.codex', 'skills', 'shared-tool', 'SKILL.md')),
    ).toBe(true)
    expect(await exists(join(untrackedDir, 'SKILL.md'))).toBe(true)
  }, 25_000)

  test('daemon uses 60s fs debounce, respects autoPush=false, pauses non-retryable errors, and backs off network failures 5m->25m->1h->wake', async () => {
    expect(FS_DEBOUNCE_MS).toBe(60_000)
    expect(DEFAULT_NETWORK_RETRY_DELAYS_MS).toEqual([
      300_000, 1_500_000, 3_600_000,
    ])

    expect(
      isTransientNetworkError(
        'fatal: unable to access https://x: Could not resolve host',
      ),
    ).toBe(true)
    expect(isTransientNetworkError('Git 命令执行超时（git ls-remote）')).toBe(
      true,
    )
    expect(
      isTransientNetworkError('fatal: Authentication failed for repo'),
    ).toBe(false)
    expect(isTransientNetworkError('Permission denied (publickey)')).toBe(false)

    // Backoff state machine: 5m -> 25m -> 1h -> suspend -> wake resets
    const backoff = createDaemonBackoff([5_000, 25_000, 60_000])
    const r1 = backoff.recordNetworkError(1_000)
    expect(r1).toMatchObject({
      action: 'retry',
      delayMs: 5_000,
      attempt: 1,
      nextRetryAt: 6_000,
    })
    expect(backoff.check('poll', 5_999)).toMatchObject({
      skip: true,
      mode: 'network-backoff',
    })
    expect(backoff.check('poll', 6_000)).toEqual({ skip: false })

    const r2 = backoff.recordNetworkError(6_000)
    expect(r2).toMatchObject({ action: 'retry', delayMs: 25_000, attempt: 2 })
    const r3 = backoff.recordNetworkError(31_000)
    expect(r3).toMatchObject({ action: 'retry', delayMs: 60_000, attempt: 3 })
    const r4 = backoff.recordNetworkError(91_000)
    expect(r4).toEqual({ action: 'suspend', shouldNotify: true })
    expect(backoff.check('poll', 999_999)).toMatchObject({
      skip: true,
      mode: 'network-suspended',
    })
    // Wake resets suspension
    expect(backoff.check('wake', 1_000_000)).toEqual({ skip: false })
    expect(backoff.mode).toBe('normal')

    // Non-retryable error pauses poll until reset / fs-change
    expect(backoff.recordNonRetryable('auth-failed')).toEqual({
      shouldNotify: true,
    })
    expect(backoff.recordNonRetryable('auth-failed')).toEqual({
      shouldNotify: false,
    })
    expect(backoff.check('poll', 1_010_000)).toMatchObject({
      skip: true,
      mode: 'paused-nonretryable',
    })
    expect(backoff.check('fs-change', 1_010_000)).toEqual({ skip: false })

    // Verify watch --once respects autoPush=false (pulls remote without pushing local draft)
    const bare = await createBareRemote()
    const a = await createDevice('watch-a')
    const b = await createDevice('watch-b')
    await a.writeSkill('from-a', 'A v1')
    await a.runCli(['remote', 'init', bare, '--apply', '--yes'])

    await b.runCli([
      'remote',
      'init',
      bare,
      '--no-auto-push',
      '--apply',
      '--yes',
    ])
    await b.writeSkill('local-draft', 'Do not auto push')
    const tick = JSON.parse(
      (await b.runCli(['remote', 'watch', '--once', '--json'])).text,
    )
    expect(tick.pushed).toBeUndefined()

    // Pull on A must NOT receive B's local-draft
    await a.runCli(['remote', 'pull'])
    expect(await exists(join(a.store, 'skills', 'local-draft'))).toBe(false)
  }, 25_000)

  test('daemon poll respects active 60s fs debounce, ignores self-written store changes during inFlight, and does not loop on blocked-secrets', async () => {
    const root = await makeTempDir('agentweave-daemon-debounce-')
    const storeDir = join(root, 'store')
    await mkdir(join(storeDir, 'skills'), { recursive: true })

    let fakeNow = 100_000
    let syncCalls = 0
    let mode: 'idle' | 'conflict-write' | 'blocked-secrets' = 'idle'
    const realSetTimeout = globalThis.setTimeout

    const mockRemote = {
      status: async () => ({
        configured: true,
        config: {
          enabled: true,
          url: '/tmp/fake.git',
          branch: 'main',
          autoPush: true,
          autoDistribute: true,
          syncDeletes: true,
          pollIntervalSec: 15,
          notify: false,
          deviceId: 'dev-test',
        },
        runtime: await readRemoteRuntimeState(root),
        daemon: { running: false },
        autostart: { supported: false, installed: false, active: false },
      }),
      sync: async () => {
        syncCalls += 1
        if (mode === 'conflict-write') {
          // Simulate git pull/rebase writing into store/ while inFlight
          await mkdir(join(storeDir, 'skills', 'pulled-during-flight'), {
            recursive: true,
          })
          await writeFile(
            join(storeDir, 'skills', 'pulled-during-flight', 'SKILL.md'),
            '---\nname: pulled-during-flight\n---\n',
            'utf8',
          )
          await new Promise((r) => realSetTimeout(r, 80))
          await updateRemoteRuntimeState(root, (cur) => ({
            ...cur,
            state: 'conflict',
            lastError: 'sync conflict',
          }))
          return {
            status: 'conflict' as const,
            pulled: {
              status: 'conflict' as const,
              changed: false,
              removedResources: [],
            },
            message: 'sync conflict',
          }
        }
        if (mode === 'blocked-secrets') {
          await updateRemoteRuntimeState(root, (cur) => ({
            ...cur,
            state: 'error',
            lastError: 'blocked plaintext secret',
          }))
          return {
            status: 'blocked-secrets' as const,
            pulled: {
              status: 'up-to-date' as const,
              changed: false,
              removedResources: [],
            },
            message: 'blocked plaintext secret',
          }
        }
        return {
          status: 'up-to-date' as const,
          pulled: {
            status: 'up-to-date' as const,
            changed: false,
            removedResources: [],
          },
        }
      },
      pull: async () => ({
        status: 'up-to-date' as const,
        changed: false,
        removedResources: [],
      }),
      notifyFailure: async () => {},
    } as unknown as RemoteService

    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    })
    try {
      const daemonPromise = runRemoteWatchDaemon({
        repositoryRoot: root,
        remote: mockRemote,
        intervalSec: 15,
        fsDebounceMs: FS_DEBOUNCE_MS,
        watchFs: true,
        now: () => fakeNow,
      })

      // Allow startup tick & fsWatcher setup to settle
      await new Promise((r) => realSetTimeout(r, 80))
      expect(syncCalls).toBe(1)

      // Move past PULL_COOLDOWN_MS and edit store/ so fs.watch arms 60s debounce
      fakeNow += 5_000
      await mkdir(join(storeDir, 'skills', 'draft-edit'), { recursive: true })
      await writeFile(
        join(storeDir, 'skills', 'draft-edit', 'SKILL.md'),
        '---\nname: draft-edit\n---\n',
        'utf8',
      )
      await new Promise((r) => realSetTimeout(r, 120))

      const advanceClock = async (totalMs: number) => {
        let left = totalMs
        while (left > 0) {
          const chunk = Math.min(15_000, left)
          fakeNow += chunk
          await vi.advanceTimersByTimeAsync(chunk)
          left -= chunk
        }
      }

      // Polls at 15s, 30s, 45s MUST NOT bypass the active 60s fs debounce
      await advanceClock(45_000)
      expect(syncCalls).toBe(1)

      // Advancing past 60s triggers the debounced fs-change sync; simulate self-write + conflict
      mode = 'conflict-write'
      await advanceClock(16_000)
      // Wait enough real wall-clock time for OS fs.watch (e.g. macOS FSEvents) to flush while still inside PULL_COOLDOWN_MS
      await new Promise((r) => realSetTimeout(r, 400))
      expect(syncCalls).toBe(2)

      // Self-written store changes during inFlight + subsequent polls (80s total) must NOT loop
      await advanceClock(80_000)
      await new Promise((r) => realSetTimeout(r, 120))
      expect(syncCalls).toBe(2)

      // Now trigger a real user fs-change after cooldown while blocked-secrets occurs
      mode = 'blocked-secrets'
      fakeNow += 5_000
      await writeFile(
        join(storeDir, 'skills', 'draft-edit', 'SKILL.md'),
        '---\nname: draft-edit\n---\nv2\n',
        'utf8',
      )
      await new Promise((r) => realSetTimeout(r, 120))
      await advanceClock(61_000)
      await new Promise((r) => realSetTimeout(r, 80))
      expect(syncCalls).toBe(3)

      // Subsequent polls must NOT loop because runtime.state === 'error'
      await advanceClock(45_000)
      expect(syncCalls).toBe(3)

      await requestDaemonStop(root)
      await vi.advanceTimersByTimeAsync(1_000)
      await daemonPromise
    } finally {
      vi.useRealTimers()
    }
  }, 20_000)

  test('detectCrossOsMcpPath avoids false positives for Windows bridge commands and URL/relative-like args while scanning per-file and plugin MCPs', () => {
    // Windows bridge commands must NOT flag POSIX paths in args
    for (const [command, args] of [
      ['docker', ['run', '-v', '/opt/data:/app/src', 'mcp-img']],
      ['docker.exe', ['exec', 'ctr', '/usr/bin/node', '/home/dev/server.js']],
      ['wsl', ['--', '/usr/local/bin/my-mcp']],
      ['ssh.exe', ['prod-box', '/opt/mcp/server']],
      ['podman', ['run', '-w', '/var/app', 'img']],
    ] as const) {
      expect(
        detectCrossOsMcpPath(
          { kind: 'mcp', id: 'bridge', config: { command, args: [...args] } },
          'win32',
        ),
      ).toBeUndefined()
    }

    // Non-root POSIX-like args such as /api/v1 or /app/src must NOT trigger false positives
    expect(
      detectCrossOsMcpPath(
        {
          kind: 'mcp',
          id: 'api-mcp',
          config: {
            command: 'npx',
            args: ['-y', '@acme/mcp', '--path', '/api/v1', '/app/src'],
          },
        },
        'win32',
      ),
    ).toBeUndefined()

    // Explicit host root paths in args and nested POSIX commands still trigger on win32
    expect(
      detectCrossOsMcpPath(
        {
          kind: 'mcp',
          id: 'host-arg',
          config: { command: 'npx', args: ['/Users/alice/mcp.js'] },
        },
        'win32',
      ),
    ).toBeDefined()
    expect(
      detectCrossOsMcpPath(
        {
          kind: 'mcp',
          id: 'custom-cmd',
          config: { command: '/custom/bin/mcp' },
        },
        'win32',
      ),
    ).toBeDefined()

    // scanTreeForHostSpecificMcpPaths covers store/mcp/*.json and plugins/*/.mcp.json
    const b64 = (obj: unknown) =>
      Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
    const warnings = scanTreeForHostSpecificMcpPaths({
      files: {
        'mcp/win-tool.json': b64({ command: 'C:\\Tools\\tool.exe', args: [] }),
        'mcp/safe-docker.json': b64({
          command: 'docker',
          args: ['run', '-v', '/opt/x:/app/src', 'img'],
        }),
        'plugins/demo/.mcp.json': b64({
          mcpServers: {
            localBin: { command: '/opt/homebrew/bin/demo-mcp', args: [] },
            apiOk: { command: 'npx', args: ['-y', 'demo', '/api/v1'] },
          },
        }),
      },
    })
    expect(warnings.some((w) => w.includes('mcp:win-tool'))).toBe(true)
    expect(warnings.some((w) => w.includes('plugin:demo/mcp:localBin'))).toBe(
      true,
    )
    expect(warnings.some((w) => w.includes('safe-docker'))).toBe(false)
    expect(warnings.some((w) => w.includes('apiOk'))).toBe(false)
  })

  test('self-update-detect skips Windows drive realpath only on non-win32 hosts', async () => {
    const winNpmPath =
      'C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@agentweave\\cli\\dist\\cli.mjs'
    if (process.platform !== 'win32') {
      const detected = detectInstallMethod(winNpmPath)
      expect(detected).toMatchObject({
        kind: 'npm',
        supported: true,
        entryPath: winNpmPath,
      })
    }

    // Create a mock local workspace checkout and verify realpath/checkout detection runs even when platform === 'win32'
    const fakeWs = await makeTempDir('agentweave-ws-detect-')
    await mkdir(join(fakeWs, 'packages', 'core'), { recursive: true })
    await mkdir(join(fakeWs, 'packages', 'cli', 'dist'), { recursive: true })
    await writeFile(
      join(fakeWs, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
      'utf8',
    )
    await writeFile(
      join(fakeWs, 'packages', 'core', 'package.json'),
      '{"name":"@agentweave/core"}',
      'utf8',
    )
    const cliMjs = join(fakeWs, 'packages', 'cli', 'dist', 'cli.mjs')
    await writeFile(cliMjs, '// cli', 'utf8')

    const origDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    try {
      Object.defineProperty(process, 'platform', {
        value: 'win32',
        configurable: true,
      })
      // Under win32, isForeignWindowsPath is false so local workspace detection executes
      expect(detectInstallMethod(cliMjs).kind).toBe('local-dev')
      // And Windows drive path is NOT skipped via isForeignWindowsPath (resolve() is invoked)
      const resolvedOnWin = detectInstallMethod(winNpmPath)
      expect(resolvedOnWin.entryPath).not.toBe(winNpmPath)
    } finally {
      if (origDescriptor) {
        Object.defineProperty(process, 'platform', origDescriptor)
      }
    }
  })

  test('canonicalizes remote URLs for single-repo comparison across shorthand, SSH, HTTPS, and .git variants', async () => {
    const shorthandHttps = expandGithubShorthand('Owner/My-Repo', 'https')
    const variants = [
      shorthandHttps,
      'https://github.com/owner/my-repo',
      'https://github.com/owner/my-repo.git/',
      'git@github.com:Owner/My-Repo.git',
      'ssh://git@github.com/owner/my-repo.git',
      'ssh://git@github.com:22/owner/my-repo',
    ]
    const expected = canonicalRemoteUrl(variants[0])
    expect(expected).toBe('github.com/owner/my-repo')
    for (const v of variants) {
      expect(canonicalRemoteUrl(v)).toBe(expected)
    }
    expect(canonicalRemoteUrl('C:\\Repos\\AgentWeave\\')).toBe(
      'c:/Repos/AgentWeave',
    )

    // Previewing a bound GitHub SSH repo via shorthand HTTPS URL returns already-linked
    const root = await makeTempDir('agentweave-canon-init-')
    const result = await runRemoteInit(
      {
        home: root,
        repositoryRoot: root,
        readSettings: async () => ({
          version: 1,
          initialized: true,
          remote: {
            enabled: true,
            url: 'git@github.com:Owner/My-Repo.git',
            branch: 'main',
            autoPush: true,
            autoDistribute: true,
            syncDeletes: true,
            pollIntervalSec: 60,
            notify: true,
            deviceId: 'dev-1',
          },
        }),
        saveSettings: async () => {},
        distributeAll: async () => ({
          appliedTargets: [],
          changes: 0,
          skipped: true,
        }),
      },
      { url: expandGithubShorthand('owner/my-repo', 'https'), apply: false },
    )
    expect(result.mode).toBe('already-linked')
    expect(result.url).toBe('git@github.com:Owner/My-Repo.git')

    // Also verify CLI local bare repo trailing-slash normalization
    const bare = await createBareRemote()
    const dev = await createDevice('canon-cli')
    await dev.writeSkill('s1', 'Body')
    await dev.runCli(['remote', 'init', bare, '--apply', '--yes'])
    const preview = JSON.parse(
      (await dev.runCli(['remote', 'init', `${bare}/`, '--json'])).text,
    )
    expect(preview.mode).toBe('already-linked')
  }, 25_000)

  test('supports remote pull --allow-secrets, persists error on blocked-secrets, and rejects unexpected positional args in remote config', async () => {
    const bare = await createBareRemote()
    const a = await createDevice('sec-a')
    const b = await createDevice('sec-b')

    await a.writeSkill('base', 'v1')
    await a.runCli(['remote', 'init', bare, '--apply', '--yes'])
    await b.runCli([
      'remote',
      'init',
      bare,
      '--no-auto-push',
      '--apply',
      '--yes',
    ])

    // Reject extra positional args on remote config (e.g. typo: remote config interval 120)
    await expect(
      b.runCli(['remote', 'config', 'interval', '120']),
    ).rejects.toThrow(/多余的参数|选项/u)

    // Device A pushes a clean update while Device B has a dirty local plaintext secret
    await a.writeSkill('from-a', 'clean remote skill')
    await a.runCli(['remote', 'push'])
    const fakeToken = `ghp_${'A1b2C3d4E5f6'.repeat(3)}`
    await b.writeMcp({
      leaky: {
        command: 'npx',
        args: ['-y', '@acme/mcp'],
        env: { GITHUB_TOKEN: fakeToken },
      },
    })

    // remote push blocked-secrets persists error state
    const pushBlocked = JSON.parse(
      (await b.runCli(['remote', 'push', '--json'])).text,
    )
    expect(pushBlocked.status).toBe('blocked-secrets')
    const statusAfterPush = JSON.parse(
      (await b.runCli(['remote', 'status', '--json'])).text,
    )
    expect(statusAfterPush.runtime.state).toBe('error')
    expect(statusAfterPush.runtime.lastError).toBeTruthy()

    // remote pull without --allow-secrets aborts and persists error state
    const pullBlocked = JSON.parse(
      (await b.runCli(['remote', 'pull', '--json'])).text,
    )
    expect(pullBlocked.status).toBe('error')
    expect(pullBlocked.secretWarnings?.length).toBeGreaterThan(0)
    const statusAfterPullErr = JSON.parse(
      (await b.runCli(['remote', 'status', '--json'])).text,
    )
    expect(statusAfterPullErr.runtime.state).toBe('error')

    // remote pull --allow-secrets succeeds and clears error state
    const pullAllowed = JSON.parse(
      (await b.runCli(['remote', 'pull', '--allow-secrets', '--json'])).text,
    )
    expect(pullAllowed.status).toBe('pulled')
    expect(await exists(join(b.store, 'skills', 'from-a', 'SKILL.md'))).toBe(
      true,
    )
    const statusAfterAllow = JSON.parse(
      (await b.runCli(['remote', 'status', '--json'])).text,
    )
    expect(statusAfterAllow.runtime.state).toBe('idle')
  }, 25_000)

  test('does not delete shared skill pool on policy split when autoDistribute is false', async () => {
    const bare = await createBareRemote()
    const a = await createDevice('split-a')
    const b = await createDevice('split-b')

    await a.writeSkill('shared-split', 'Shared skill body')
    await a.runCli(['remote', 'init', bare, '--apply', '--yes'])
    await b.runCli(['remote', 'init', bare, '--apply', '--yes'])

    expect(
      await exists(
        join(b.home, '.agents', 'skills', 'shared-split', 'SKILL.md'),
      ),
    ).toBe(true)

    // Device A excludes cursor from skill:shared-split
    await a.runCli(['policy', 'exclude', 'cursor', 'skill:shared-split'])

    // Device B pulls with --no-sync (autoDistribute: false) while syncDeletes is true
    const pullB = JSON.parse(
      (await b.runCli(['remote', 'pull', '--no-sync', '--json'])).text,
    )
    expect(pullB.status).toBe('pulled')
    // Shared skill pool MUST still exist so allowed targets don't lose the skill before sync
    expect(
      await exists(
        join(b.home, '.agents', 'skills', 'shared-split', 'SKILL.md'),
      ),
    ).toBe(true)
    expect(
      pullB.warnings?.some((w: string) => w.includes('shared-split')),
    ).toBe(true)
  }, 25_000)

  test('remote resolve prunes newly policy-excluded resources when applying conflict resolution', async () => {
    const bare = await createBareRemote()
    const a = await createDevice('resolve-pol-a')
    const b = await createDevice('resolve-pol-b')

    await a.writeSkill('conflict-skill', 'v1 base')
    await a.writeMcp({
      keepMe: { command: 'npx', args: ['-y', '@example/keep'] },
      dropMe: { command: 'npx', args: ['-y', '@example/drop'] },
    })
    await a.runCli(['remote', 'init', bare, '--apply', '--yes'])
    await b.runCli([
      'remote',
      'init',
      bare,
      '--no-auto-push',
      '--apply',
      '--yes',
    ])

    const beforeMcp = JSON.parse(
      await readFile(join(b.home, '.cursor', 'mcp.json'), 'utf8'),
    )
    expect(beforeMcp.mcpServers.dropMe).toBeDefined()

    // Device A edits conflict-skill AND excludes mcp:dropMe for cursor
    await a.writeSkill('conflict-skill', 'v2 from A')
    await a.runCli(['policy', 'exclude', 'cursor', 'mcp:dropMe'])

    // Device B edits conflict-skill differently to trigger a 3-way conflict
    await b.writeSkill('conflict-skill', 'v2 from B')
    const pullConflict = JSON.parse(
      (await b.runCli(['remote', 'pull', '--json'])).text,
    )
    expect(pullConflict.status).toBe('conflict')

    // Resolving with --conflict remote --apply also prunes mcp:dropMe on cursor
    const resolved = JSON.parse(
      (
        await b.runCli([
          'remote',
          'resolve',
          '--conflict',
          'remote',
          '--apply',
          '--yes',
          '--json',
        ])
      ).text,
    )
    expect(resolved.applied).toBe(true)
    const afterMcp = JSON.parse(
      await readFile(join(b.home, '.cursor', 'mcp.json'), 'utf8'),
    )
    expect(afterMcp.mcpServers.keepMe).toBeDefined()
    expect(afterMcp.mcpServers.dropMe).toBeUndefined()
  }, 25_000)

  test('autostart-templates filters fnm_multishells, escapes systemd %/$, and handles Windows VBS trailing backslashes', () => {
    const warnings: string[] = []
    const envPath = buildAutostartPath({
      currentPath:
        '/tmp/fnm_multishells/99881_171000/bin:/usr/local/bin:/usr/bin',
      home: '/home/alice',
      platform: 'linux',
      onWarning: (w) => warnings.push(w),
    })
    expect(envPath).not.toContain('fnm_multishells')
    expect(envPath).toContain('/usr/local/bin')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('fnm_multishells')

    const unit = buildLinuxSystemdUnit({
      nodePath: '/opt/node%22/$HOME/node',
      cliPath: '/opt/cli%1/dist/cli.mjs',
      watchArgs: ['remote', 'watch', '--root', '/home/a%b/$dir/AgentWeave\n'],
      envPath: '/home/a%b/bin:/usr/bin\r\n',
      agentweaveHome: '/home/a%b/AW',
    })
    expect(unit).toContain('Environment="PATH=/home/a%%b/bin:/usr/bin"')
    expect(unit).toContain('Environment="AGENTWEAVE_HOME=/home/a%%b/AW"')
    expect(unit).toContain(
      'ExecStart="/opt/node%%22/$$HOME/node" "/opt/cli%%1/dist/cli.mjs"',
    )
    expect(unit).toContain('"/home/a%%b/$$dir/AgentWeave"')
    expect(unit).not.toContain('\r')

    const vbs = buildWindowsVbsLauncher({
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      cliPath: 'C:\\Users\\Alice\\cli.mjs',
      watchArgs: ['remote', 'watch', '--root', 'C:\\Users\\Alice\\Dir\\'],
      agentweaveHome: 'C:\\Users\\Alice\\AW\r\n',
    })
    expect(vbs).toContain(
      'WshShell.Environment("PROCESS")("AGENTWEAVE_HOME") = "C:\\Users\\Alice\\AW"',
    )
    // Trailing backslash before closing quote must be doubled for Win32 CommandLineToArgvW
    expect(vbs).toContain('""C:\\Users\\Alice\\Dir\\\\""')
    expect(vbs).not.toMatch(/AW\r?\n"/u)
  })

  test('resolveAutostartPaths resolves fnm_multishells symlinks to persistent bin/cli paths and separates launchd log', async () => {
    if (process.platform === 'win32') return
    const sandbox = await makeTempDir('agentweave-fnm-symlink-')
    const persistentInstall = join(
      sandbox,
      'fnm',
      'node-versions',
      'v24.0.0',
      'installation',
    )
    const persistentBin = join(persistentInstall, 'bin')
    const persistentCli = join(
      persistentInstall,
      'lib',
      'node_modules',
      '@agentweave',
      'cli',
      'dist',
      'cli.mjs',
    )
    await mkdir(persistentBin, { recursive: true })
    await mkdir(
      join(
        persistentInstall,
        'lib',
        'node_modules',
        '@agentweave',
        'cli',
        'dist',
      ),
      {
        recursive: true,
      },
    )
    await writeFile(join(persistentBin, 'node'), '#!/bin/sh\n', 'utf8')
    await writeFile(persistentCli, '// cli\n', 'utf8')
    await symlink(persistentCli, join(persistentBin, 'agentweave'))

    const multishellDir = join(sandbox, 'fnm_multishells', '4691_1798594994178')
    await mkdir(join(sandbox, 'fnm_multishells'), { recursive: true })
    await symlink(persistentInstall, multishellDir)

    const resolvedPaths = resolveAutostartPaths({
      home: sandbox,
      repositoryRoot: join(sandbox, 'AgentWeave'),
      platform: 'darwin',
      nodePath: join(multishellDir, 'bin', 'node'),
      cliPath: join(multishellDir, 'bin', 'agentweave'),
      envPath: `${join(multishellDir, 'bin')}:/opt/homebrew/bin`,
    })

    const realPersistentCli = await realpath(persistentCli)
    const realPersistentBin = await realpath(persistentBin)
    expect(resolvedPaths.cliPath).toBe(realPersistentCli)
    expect(resolvedPaths.cliPath).not.toContain('fnm_multishells')
    expect(resolvedPaths.nodePath).toBe(join(realPersistentBin, 'node'))
    expect(resolvedPaths.envPath).not.toContain('fnm_multishells')
    expect(resolvedPaths.envPath).toContain(realPersistentBin)
    expect(resolvedPaths.logPath.endsWith('remote-launchd.log')).toBe(true)
  })

  test('parses screen-lock output across macOS/Windows/Linux and runs adaptive 1m->5m->15m schedule with unlock resume', async () => {
    // 1) Cross-platform lock output parsers
    expect(parseMacosLockOutput('  "CGSSessionScreenIsLocked" = Yes')).toBe(
      true,
    )
    expect(parseMacosLockOutput('  "kCGSSessionOnConsoleKey" = Yes')).toBe(
      false,
    )
    expect(
      parseWindowsLockOutput('LogonUI.exe                   1234 Console'),
    ).toBe(true)
    expect(parseWindowsLockOutput('INFO: No tasks are running')).toBe(false)
    expect(parseLinuxLockOutput('yes\n')).toBe(true)
    expect(parseLinuxLockOutput('no\n')).toBe(false)
    expect(
      await isScreenLocked('darwin', { AGENTWEAVE_DISABLE_LOCK_DETECT: '1' }),
    ).toBe(false)
    expect(await isScreenLocked('linux', {})).toBe(false)

    // 2) Adaptive poll schedule: 1m -> 5m (at 10m idle) -> 15m (at 40m idle), resets on activity, guards clock jump
    const sched = createAdaptivePollSchedule({ baseIntervalMs: 60_000 }, 0)
    expect(sched.currentIntervalMs(0)).toBe(60_000)
    expect(sched.isDue(59_999)).toBe(false)
    expect(sched.isDue(60_000)).toBe(true)
    expect(sched.markIdleTick(60_000)).toMatchObject({
      intervalMs: 60_000,
      tierChanged: false,
    })
    // 10m idle -> 5m tier
    expect(sched.markIdleTick(10 * 60_000)).toMatchObject({
      intervalMs: 5 * 60_000,
      tierChanged: true,
    })
    // 40m idle -> 15m tier
    expect(sched.markIdleTick(40 * 60_000)).toMatchObject({
      intervalMs: 15 * 60_000,
      tierChanged: true,
    })
    // Activity resets immediately to 1m
    expect(sched.markActivity(45 * 60_000)).toEqual({
      intervalMs: 60_000,
      tierChanged: true,
    })
    // Custom base > 15m is respected without speeding up
    const slowSched = createAdaptivePollSchedule(
      { baseIntervalMs: 30 * 60_000 },
      0,
    )
    expect(slowSched.currentIntervalMs(60 * 60_000)).toBe(30 * 60_000)

    // 3) Backoff: unlock/wake resets network-suspended but does NOT reset paused-nonretryable
    const backoff = createDaemonBackoff([1_000])
    backoff.recordNetworkError(0)
    backoff.recordNetworkError(2_000)
    expect(backoff.mode).toBe('network-suspended')
    expect(backoff.check('unlock', 5_000)).toEqual({ skip: false })
    expect(backoff.mode).toBe('normal')

    backoff.recordNonRetryable('conflict:x')
    expect(backoff.check('unlock', 6_000)).toMatchObject({
      skip: true,
      mode: 'paused-nonretryable',
    })
    expect(backoff.check('wake', 7_000)).toMatchObject({
      skip: true,
      mode: 'paused-nonretryable',
    })

    // 4) Live daemon pauses network sync while locked and syncs immediately upon unlock
    const root = await makeTempDir('agentweave-lock-daemon-')
    let locked = true
    let syncCalls = 0
    const logs: string[] = []
    const mockRemote = {
      status: async () => ({
        configured: true,
        config: {
          enabled: true,
          url: 'https://example.com/store.git',
          branch: 'main',
          autoPush: true,
          autoDistribute: true,
          syncDeletes: true,
          pollIntervalSec: 15,
          notify: false,
          deviceId: 'lock-test',
        },
        runtime: { state: 'idle' as const },
        git: { initialized: true, dirty: false },
        daemon: { running: false },
        autostart: {
          platform: process.platform,
          supported: true,
          installed: false,
          method: 'unsupported' as const,
        },
      }),
      sync: async () => {
        syncCalls += 1
        return {
          status: 'up-to-date' as const,
          pulled: {
            status: 'up-to-date' as const,
            changed: false,
            removedResources: [],
          },
        }
      },
      pull: async () => ({
        status: 'up-to-date' as const,
        changed: false,
        removedResources: [],
      }),
      notifyFailure: async () => {},
    } as unknown as RemoteService

    const daemonPromise = runRemoteWatchDaemon({
      repositoryRoot: root,
      remote: mockRemote,
      intervalSec: 15,
      watchFs: false,
      heartbeatMs: 30,
      wakeGapMs: 5_000,
      checkScreenLocked: async () => locked,
      onLog: (line) => logs.push(line),
    })

    // Wait for startup + locked heartbeat ticks: only startup sync (1) should have run
    await new Promise((r) => setTimeout(r, 140))
    expect(syncCalls).toBe(1)
    expect(logs.some((l) => l.includes('[lock]'))).toBe(true)

    // Unlock -> next heartbeat immediately triggers unlock sync
    locked = false
    await new Promise((r) => setTimeout(r, 120))
    expect(syncCalls).toBe(2)
    expect(logs.some((l) => l.includes('[unlock]'))).toBe(true)

    await requestDaemonStop(root)
    await daemonPromise
  }, 15_000)
})
