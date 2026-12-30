import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import {
  expandGithubShorthand,
  isGithubShorthand,
} from '../commands/remote-format.js'
import { runRemoteWatchDaemon } from '../remote/daemon.js'
import { readCommitStoreTree } from '../remote/git-tree.js'
import { runGit } from '../remote/git-client.js'
import { createRemoteService } from '../remote/remote-service.js'
import { requestDaemonStop } from '../remote/remote-state.js'
import { readSettings, saveSettings } from '../service/helpers.js'
import {
  buildUpgradeInvocation,
  detectInstallMethod,
} from '../service/self-update.js'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) =>
        rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
      ),
  )
})

describe('self-update install detection and command safety', () => {
  test('accurately classifies package managers, local checkouts, and ephemeral caches', () => {
    expect(detectInstallMethod('/repo/packages/cli/src/cli.ts').kind).toBe(
      'local-dev',
    )
    expect(
      detectInstallMethod(
        '/Users/me/.npm/_npx/abc123/node_modules/@agentweave/cli/dist/cli.mjs',
      ).kind,
    ).toBe('ephemeral')
    expect(
      detectInstallMethod(
        '/Users/me/.volta/tools/image/packages/@agentweave/cli/dist/cli.mjs',
        { VOLTA_HOME: '/Users/me/.volta' },
      ),
    ).toMatchObject({ kind: 'volta', supported: true })
    expect(
      detectInstallMethod(
        '/Users/me/.bun/install/global/node_modules/@agentweave/cli/dist/cli.mjs',
        { BUN_INSTALL: '/Users/me/.bun' },
      ),
    ).toMatchObject({ kind: 'bun', supported: true })
    expect(
      detectInstallMethod(
        'C:\\Users\\me\\AppData\\Local\\pnpm\\global\\5\\node_modules\\@agentweave\\cli\\dist\\cli.mjs',
      ),
    ).toMatchObject({ kind: 'pnpm', supported: true })
    expect(
      detectInstallMethod(
        '/usr/local/lib/node_modules/@agentweave/cli/dist/cli.mjs',
      ),
    ).toMatchObject({ kind: 'npm', supported: true })
    expect(
      detectInstallMethod('/opt/homebrew/Cellar/agentweave/cli.mjs'),
    ).toMatchObject({ kind: 'unknown', supported: false })
  })

  test('builds safe cross-platform upgrade invocations and rejects invalid semver', () => {
    expect(() => buildUpgradeInvocation('npm', '2.0.0 && rm -rf /')).toThrow(
      '无效的目标版本号',
    )
    expect(
      buildUpgradeInvocation('volta', '2.1.0', { platform: 'win32' }),
    ).toEqual({
      command: 'volta.exe',
      args: ['install', '@agentweave/cli@2.1.0'],
      display: 'volta install @agentweave/cli@2.1.0',
    })
    expect(
      buildUpgradeInvocation('bun', '2.1.0', { platform: 'darwin' }),
    ).toEqual({
      command: 'bun',
      args: ['add', '-g', '@agentweave/cli@2.1.0'],
      display: 'bun add -g @agentweave/cli@2.1.0',
    })
    expect(
      buildUpgradeInvocation('pnpm', '2.1.0', { platform: 'win32' }),
    ).toEqual({
      command: 'cmd.exe',
      args: ['/d', '/s', '/c', 'pnpm.cmd', 'add', '-g', '@agentweave/cli@2.1.0'],
      display: 'pnpm add -g @agentweave/cli@2.1.0',
    })
    expect(
      buildUpgradeInvocation('pnpm', '2.1.0', { platform: 'linux' }),
    ).toEqual({
      command: 'pnpm',
      args: ['add', '-g', '@agentweave/cli@2.1.0'],
      display: 'pnpm add -g @agentweave/cli@2.1.0',
    })
  })

  test('validates GitHub owner/repo shorthand safely', () => {
    expect(isGithubShorthand('bosens-China/my-agentweave')).toBe(true)
    expect(isGithubShorthand('-evil/repo')).toBe(false)
    expect(isGithubShorthand('./local/repo')).toBe(false)
    expect(isGithubShorthand('https://github.com/a/b.git')).toBe(false)
    expect(expandGithubShorthand('alice/cfg', 'https')).toBe(
      'https://github.com/alice/cfg.git',
    )
    expect(expandGithubShorthand('alice/cfg', 'ssh')).toBe(
      'git@github.com:alice/cfg.git',
    )
  })

  test('readCommitStoreTree throws on invalid git ref instead of returning empty tree', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aw-git-err-'))
    tempDirs.push(dir)
    await runGit(['init'], { cwd: dir })
    await expect(readCommitStoreTree(dir, 'nonexistent-ref-xyz')).rejects.toThrow(
      '无法读取提交',
    )
  })

  test('watch daemon shuts down gracefully via cross-platform stop signal file', async () => {
    const home = await mkdtemp(join(tmpdir(), 'aw-daemon-stop-'))
    tempDirs.push(home)
    const bare = join(home, 'bare.git')
    const root = join(home, 'AgentWeave')
    const settingsPath = join(root, 'agentweave-settings.json')
    await runGit(['init', '--bare', '-b', 'main', bare], { cwd: home }).catch(
      async () => {
        await runGit(['init', '--bare', bare], { cwd: home })
        await runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: bare })
      },
    )
    const remote = createRemoteService({
      home,
      repositoryRoot: root,
      readSettings: () => readSettings(settingsPath),
      saveSettings: (s) => saveSettings(root, settingsPath, s),
      mutate: (fn) => fn(),
      distributeAll: async () => ({ appliedTargets: [], changes: 0, skipped: true }),
      pruneResources: async () => 0,
      notifier: async () => false,
    })
    await remote.init({ url: bare, apply: true })

    const prevSkip = process.env.AGENTWEAVE_SKIP_OS_AUTOSTART
    process.env.AGENTWEAVE_SKIP_OS_AUTOSTART = '1'
    try {
      let stopped = false
      const daemonPromise = runRemoteWatchDaemon({
        repositoryRoot: root,
        remote,
        intervalSec: 60,
        watchFs: false,
        onLog: (line) => {
          if (!stopped && line.includes('守护进程已启动')) {
            stopped = true
            void requestDaemonStop(root)
          }
        },
      })
      const exitResult = await daemonPromise
      expect(exitResult).toMatchObject({
        status: 'up-to-date',
        message: '守护进程已退出。',
      })
    } finally {
      if (prevSkip === undefined) delete process.env.AGENTWEAVE_SKIP_OS_AUTOSTART
      else process.env.AGENTWEAVE_SKIP_OS_AUTOSTART = prevSkip
    }
  }, 15_000)
})
