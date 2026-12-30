import { access, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { runCli as executeCli } from '../cli-runner.js'
import {
  buildLinuxSystemdUnit,
  buildMacosLaunchdPlist,
  buildWatchArgs,
  buildWindowsVbsLauncher,
  disableAutostart,
  enableAutostart,
  getAutostartStatus,
} from '../remote/autostart.js'
import { runGit } from '../remote/git-client.js'
import { createRemoteService } from '../remote/remote-service.js'
import { scanTreeForSecrets } from '../remote/secrets.js'
import { readSettings, saveSettings } from '../service/helpers.js'
import { installFixtureAgents } from './installed-fixture.js'

const tempDirs: string[] = []

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function createBareRemote() {
  const bareDir = await makeTempDir('agentweave-bare-')
  await runGit(['init', '--bare', '-b', 'main'], { cwd: bareDir }).catch(async () => {
    await runGit(['init', '--bare'], { cwd: bareDir })
    await runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: bareDir })
  })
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
      return {
        text: output.join('\n'),
        exitCode: process.exitCode ?? 0,
      }
    } finally {
      process.exitCode = undefined
      if (prevNotify === undefined) delete process.env.AGENTWEAVE_DISABLE_NOTIFY
      else process.env.AGENTWEAVE_DISABLE_NOTIFY = prevNotify
      if (prevAutostart === undefined) delete process.env.AGENTWEAVE_SKIP_OS_AUTOSTART
      else process.env.AGENTWEAVE_SKIP_OS_AUTOSTART = prevAutostart
    }
  }

  async function writeSkill(id: string, body: string) {
    const dir = join(store, 'skills', id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), `---\nname: ${id}\n---\n\n${body}\n`, 'utf8')
  }

  async function writeRules(body: string) {
    await mkdir(store, { recursive: true })
    await writeFile(join(store, 'AGENTS.md'), `${body}\n`, 'utf8')
  }

  async function writeMcp(servers: Record<string, unknown>) {
    await mkdir(store, { recursive: true })
    await writeFile(
      join(store, 'mcp.json'),
      `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`,
      'utf8',
    )
  }

  return { home, root, store, runCli, writeSkill, writeRules, writeMcp }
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
    tempDirs
      .splice(0)
      .map((dir) =>
        rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
      ),
  )
})

describe('optional git remote sync and daemon', () => {
  test('is completely opt-in with zero impact when unconfigured', async () => {
    const device = await createDevice('optin')
    await device.writeSkill('local-only', 'Local skill')
    await device.runCli(['init', '--skip'])

    const remoteStatus = JSON.parse((await device.runCli(['remote', 'status', '--json'])).text)
    expect(remoteStatus.configured).toBe(false)
    expect(remoteStatus.git.initialized).toBe(false)
    expect(await exists(join(device.root, '.git'))).toBe(false)

    const overviewStatus = JSON.parse((await device.runCli(['status', '--json'])).text)
    expect(overviewStatus.remote).toBeUndefined()
  })

  test(
    'handles first-device bootstrap, second-device union + conflict resolution, immediate auto-push, and targeted delete sync',
    async () => {
    const bare = await createBareRemote()
    const mac = await createDevice('mac')
    const win = await createDevice('win')

    // Device A (macOS): alpha, shared(v1), AGENTS.md, mcp:github
    await mac.writeSkill('alpha', 'Alpha from mac')
    await mac.writeSkill('shared', 'Shared v1 from mac')
    await mac.writeRules('# Global Rules\n\nCommon rule')
    await mac.writeMcp({
      github: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' },
      },
    })

    // Preview must be read-only
    const macPreview = JSON.parse((await mac.runCli(['remote', 'init', bare, '--json'])).text)
    expect(macPreview).toMatchObject({
      mode: 'bootstrap-push',
      applied: false,
      remoteEmpty: true,
    })
    expect(await exists(join(mac.root, '.git'))).toBe(false)

    // Apply bootstrap push on Device A
    const macInit = JSON.parse(
      (await mac.runCli(['remote', 'init', bare, '--apply', '--yes', '--json'])).text,
    )
    expect(macInit).toMatchObject({
      mode: 'bootstrap-push',
      applied: true,
      pushed: true,
    })
    expect(await exists(join(mac.root, '.git'))).toBe(true)
    expect(await exists(join(mac.root, '.gitignore'))).toBe(true)
    expect(await exists(join(mac.root, '.gitattributes'))).toBe(true)

    // Verify .gitignore isolates agentweave-settings.json
    const ignored = await runGit(['check-ignore', 'agentweave-settings.json'], {
      cwd: mac.root,
    })
    expect(ignored).toBe('agentweave-settings.json')

    // Device B (Windows): beta, shared(v2 conflict), same AGENTS.md
    await win.writeSkill('beta', 'Beta from win')
    await win.writeSkill('shared', 'Shared v2 from win')
    await win.writeRules('# Global Rules\n\nCommon rule')

    // Preview join on Device B: union + 1 conflict
    const winPreview = JSON.parse((await win.runCli(['remote', 'init', bare, '--json'])).text)
    expect(winPreview.mode).toBe('join-merge')
    expect(winPreview.applied).toBe(false)
    expect(winPreview.remoteOnly.map((i: { key: string }) => i.key)).toEqual([
      'mcp:github',
      'skill:alpha',
    ])
    expect(winPreview.localOnly.map((i: { key: string }) => i.key)).toEqual([
      'skill:beta',
    ])
    expect(winPreview.same.map((i: { key: string }) => i.key)).toEqual([
      'instructions:agents',
    ])
    expect(winPreview.conflicts.map((i: { key: string }) => i.key)).toEqual([
      'skill:shared',
    ])

    // Unresolved conflict must fail without modifying disk; missing --yes in non-interactive mode must also fail
    await expect(
      win.runCli(['remote', 'init', bare, '--apply', '--json']),
    ).rejects.toThrow('显式传入 --yes')
    await expect(
      win.runCli(['remote', 'init', bare, '--apply', '--yes', '--json']),
    ).rejects.toThrow('存在未解决的冲突项')

    // Resolve skill:shared=local and apply join-merge
    const winInit = JSON.parse(
      (
        await win.runCli([
          'remote',
          'init',
          bare,
          '--apply',
          '--yes',
          '--resolve',
          'skill:shared=local',
          '--json',
        ])
      ).text,
    )
    expect(winInit).toMatchObject({
      mode: 'join-merge',
      applied: true,
      pushed: true,
    })
    expect(winInit.distributed?.appliedTargets.length).toBeGreaterThan(0)

    // Verify union landed on Device B (both store and distributed shared skills)
    expect(await exists(join(win.store, 'skills', 'alpha', 'SKILL.md'))).toBe(true)
    expect(await exists(join(win.store, 'skills', 'beta', 'SKILL.md'))).toBe(true)
    expect(await readFile(join(win.store, 'skills', 'shared', 'SKILL.md'), 'utf8')).toContain(
      'Shared v2 from win',
    )
    expect(await exists(join(win.home, '.agents', 'skills', 'alpha', 'SKILL.md'))).toBe(true)
    expect(await exists(join(win.home, '.agents', 'skills', 'beta', 'SKILL.md'))).toBe(true)

    // Verify pretty-printed .agentweave-index.json
    const indexText = await readFile(join(win.store, '.agentweave-index.json'), 'utf8')
    expect(indexText.split('\n').length).toBeGreaterThan(5)

    // Device A pulls union and distributes
    const macPull = JSON.parse((await mac.runCli(['remote', 'pull', '--json'])).text)
    expect(macPull.status).toBe('pulled')
    expect(await exists(join(mac.store, 'skills', 'beta', 'SKILL.md'))).toBe(true)
    expect(await readFile(join(mac.store, 'skills', 'shared', 'SKILL.md'), 'utf8')).toContain(
      'Shared v2 from win',
    )

    // Add an unrelated untracked local skill directly in Device B's Cursor private skills
    const untrackedPath = join(win.home, '.cursor', 'skills', 'keep-me-local', 'SKILL.md')
    await mkdir(join(win.home, '.cursor', 'skills', 'keep-me-local'), { recursive: true })
    await writeFile(untrackedPath, '---\nname: keep-me-local\n---\n\nUntracked\n', 'utf8')

    // Device A deletes skill:beta via CLI -> auto-pushes immediately!
    await mac.runCli(['remove', 'skill:beta', '--yes'])

    // Device B runs one-shot watch daemon tick -> pulls deletion, prunes ONLY skill:beta, keeps untracked!
    const winTick = JSON.parse(
      (await win.runCli(['remote', 'watch', '--once', '--json'])).text,
    )
    expect(winTick.status).toBe('synced')
    expect(winTick.pulled.removedResources).toEqual(['skill:beta'])
    expect(await exists(join(win.store, 'skills', 'beta'))).toBe(false)
    expect(await exists(join(win.home, '.agents', 'skills', 'beta'))).toBe(false)
    expect(await exists(untrackedPath)).toBe(true)
  },
  30_000)

  test(
    'aborts rebase safely on conflict, triggers deduplicated native notification, and resolves cleanly',
    async () => {
    const bare = await createBareRemote()
    const a = await createDevice('conf-a')
    const b = await createDevice('conf-b')

    await a.writeRules('# Rules\n\nBase line')
    await a.runCli(['remote', 'init', bare, '--apply', '--yes'])
    await b.runCli(['remote', 'init', bare, '--apply', '--yes'])

    // Concurrent conflicting edits to AGENTS.md
    await a.writeRules('# Rules\n\nEdited on A')
    await a.runCli(['remote', 'push'])

    await b.writeRules('# Rules\n\nEdited on B')

    const notifications: Array<{ title: string; message: string }> = []
    const settingsPath = join(b.root, 'agentweave-settings.json')
    const remoteB = createRemoteService({
      home: b.home,
      repositoryRoot: b.root,
      readSettings: () => readSettings(settingsPath),
      saveSettings: (s) => saveSettings(b.root, settingsPath, s),
      mutate: (fn) => fn(),
      distributeAll: async () => ({ appliedTargets: [], changes: 0, skipped: true }),
      pruneResources: async () => 0,
      notifier: async (n) => {
        notifications.push(n)
        return true
      },
    })

    const pull1 = await remoteB.pull()
    expect(pull1.status).toBe('conflict')
    expect(pull1.conflicts?.map((c) => c.key)).toEqual(['instructions:agents'])
    expect(notifications).toHaveLength(1)
    expect(notifications[0].title).toContain('冲突')

    // Local AGENTS.md must remain completely clean (no git conflict markers)
    const contentAfterConflict = await readFile(join(b.store, 'AGENTS.md'), 'utf8')
    expect(contentAfterConflict).not.toContain('<<<<<<<')
    expect(contentAfterConflict).toContain('Edited on B')

    // Second pull on same conflicting remote commit must NOT duplicate desktop notification
    const pull2 = await remoteB.pull()
    expect(pull2.status).toBe('conflict')
    expect(notifications).toHaveLength(1)

    // status --json exposes conflict state
    const st = JSON.parse((await b.runCli(['status', '--json'])).text)
    expect(st.remote.runtime.state).toBe('conflict')

    // Resolve choosing remote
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
    expect(await readFile(join(b.store, 'AGENTS.md'), 'utf8')).toContain('Edited on A')

    const afterStatus = JSON.parse((await b.runCli(['remote', 'status', '--json'])).text)
    expect(afterStatus.runtime.state).toBe('idle')
  },
  30_000)

  test('blocks plaintext secrets before push unless converted to env vars or allowed explicitly', async () => {
    const bare = await createBareRemote()
    const dev = await createDevice('secret')
    await dev.writeRules('Safe rules')
    await dev.runCli(['remote', 'init', bare, '--apply', '--yes'])

    const fakeKey = 'sk-proj-1234567890abcdef1234567890abcdef'
    await dev.writeMcp({
      openai: {
        command: 'npx',
        args: ['-y', 'mcp-openai'],
        env: { OPENAI_API_KEY: fakeKey },
      },
    })

    const blockedSync = await dev.runCli(['remote', 'sync', '--json'])
    expect(blockedSync.exitCode).toBe(1)
    expect(JSON.parse(blockedSync.text).status).toBe('blocked-secrets')

    const blocked = await dev.runCli(['remote', 'push', '--json'])
    expect(blocked.exitCode).toBe(1)
    const parsed = JSON.parse(blocked.text)
    expect(parsed.status).toBe('blocked-secrets')
    expect(parsed.secretWarnings.length).toBeGreaterThan(0)
    // Preview must be masked and never leak the full key
    expect(blocked.text).not.toContain(fakeKey)
    // Must not have committed the secret into local git history!
    const gitLog = await runGit(['log', '-p', '-n', '2'], { cwd: dev.root })
    expect(gitLog).not.toContain(fakeKey)

    // Using ${ENV_VAR} placeholder passes cleanly
    await dev.writeMcp({
      openai: {
        command: 'npx',
        args: ['-y', 'mcp-openai'],
        env: { OPENAI_API_KEY: '${OPENAI_API_KEY}' },
      },
    })
    const ok = await dev.runCli(['remote', 'push', '--json'])
    expect(ok.exitCode).toBe(0)
    expect(JSON.parse(ok.text).status).toBe('pushed')
  })

  test('scans secrets safely, catches plugin MCP secrets, and ignores placeholders', () => {
    const findings = scanTreeForSecrets({
      files: {
        'mcp.json': Buffer.from(
          JSON.stringify({
            mcpServers: {
              safe: {
                url: 'https://example.com/mcp',
                headers: { Authorization: 'Bearer ${API_TOKEN}' },
                env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' },
              },
              unsafe: {
                url: 'https://example.com/mcp',
                headers: { Authorization: 'Bearer real-secret-token-value-9999' },
                env: { API_KEY: 'test_live_9f8a7b6c5d4e3f2a1b0c' },
              },
            },
          }),
        ).toString('base64'),
        'plugins/demo/mcp.json': Buffer.from(
          JSON.stringify({
            mcpServers: {
              pluginSrv: {
                command: 'npx',
                env: { SERVICE_TOKEN: 'prod_secret_token_987654321' },
              },
            },
          }),
        ).toString('base64'),
      },
    })
    expect(findings).toHaveLength(3)
    expect(findings.map((f) => `${f.path}:${f.location}`).sort()).toEqual([
      'mcp.json:unsafe.env.API_KEY',
      'mcp.json:unsafe.headers.Authorization',
      'plugins/demo/mcp.json:pluginSrv.env.SERVICE_TOKEN',
    ])
    expect(findings.every((f) => !f.preview.includes('real-secret-token-value-9999'))).toBe(true)
  })

  test(
    '3-way resolve does not resurrect remote-deleted resource, push after remote ahead still distributes & prunes, and fresh-pull warns about existing local configs',
    async () => {
      const bare = await createBareRemote()
      const a = await createDevice('p1-a')
      const b = await createDevice('p1-b')
      const c = await createDevice('p1-c')

      // Bootstrap A with skill:keep, skill:to-delete, and AGENTS.md
      await a.writeSkill('keep', 'Keep v1')
      await a.writeSkill('to-delete', 'Will be deleted on A')
      await a.writeRules('# Rules\n\nBase')
      await a.runCli(['remote', 'init', bare, '--apply', '--yes'])

      // B joins cleanly
      await b.runCli(['remote', 'init', bare, '--apply', '--yes'])
      expect(await exists(join(b.home, '.agents', 'skills', 'to-delete', 'SKILL.md'))).toBe(true)

      // A deletes skill:to-delete AND edits AGENTS.md -> push
      await a.runCli(['remove', 'skill:to-delete', '--yes'])
      await a.writeRules('# Rules\n\nFrom A')
      await a.runCli(['remote', 'push'])

      // B concurrently edits AGENTS.md (without pulling) -> conflict on pull
      await b.writeRules('# Rules\n\nFrom B')
      const pullRes = await b.runCli(['remote', 'pull', '--json'])
      expect(JSON.parse(pullRes.text).status).toBe('conflict')

      // Resolve AGENTS.md choosing local; 3-way merge must NOT resurrect skill:to-delete AND must prune its distributed copy!
      await b.runCli([
        'remote',
        'resolve',
        '--resolve',
        'instructions:agents=local',
        '--apply',
        '--yes',
      ])
      expect(await exists(join(b.store, 'skills', 'to-delete'))).toBe(false)
      expect(await exists(join(b.home, '.agents', 'skills', 'to-delete'))).toBe(false)

      // Now test pushInternal when remote moved ahead: A adds skill:from-a and pushes;
      // B adds skill:from-b and calls push directly -> B must also distribute skill:from-a!
      await a.runCli(['remote', 'pull'])
      await a.writeSkill('from-a', 'Added on A')
      await a.runCli(['remote', 'push'])

      await b.writeSkill('from-b', 'Added on B')
      const bPush = JSON.parse((await b.runCli(['remote', 'push', '--json'])).text)
      expect(bPush.status).toBe('pushed')
      expect(await exists(join(b.home, '.agents', 'skills', 'from-a', 'SKILL.md'))).toBe(true)

      // Device C has empty store/ but already has an existing non-builtin Cursor skill -> fresh-pull preview warns!
      await mkdir(join(c.home, '.cursor', 'skills', 'existing-on-c'), { recursive: true })
      await writeFile(
        join(c.home, '.cursor', 'skills', 'existing-on-c', 'SKILL.md'),
        '---\nname: existing-on-c\ndescription: Pre-existing skill\n---\n\nPre-existing\n',
        'utf8',
      )
      const cPreview = JSON.parse((await c.runCli(['remote', 'init', bare, '--json'])).text)
      expect(cPreview.mode).toBe('fresh-pull')
      expect(cPreview.localExistingCount).toBeGreaterThanOrEqual(1)
      expect(cPreview.localExistingKeys).toContain('skill:existing-on-c')
    },
    30_000,
  )

  test('generates cross-platform autostart configs and supports clean disconnect', async () => {
    const home = await makeTempDir('agentweave-autostart-')
    const root = join(home, 'AgentWeave')
    const watchArgs = buildWatchArgs(root, 45)

    const plist = buildMacosLaunchdPlist({
      nodePath: '/usr/local/bin/node',
      cliPath: '/usr/local/lib/agentweave/cli.mjs',
      watchArgs,
      logPath: join(root, 'remote.log'),
    })
    expect(plist).toContain('<key>RunAtLoad</key>')
    expect(plist).toContain('<string>45</string>')

    const vbs = buildWindowsVbsLauncher({
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      cliPath: 'C:\\Users\\me\\cli.mjs',
      watchArgs,
    })
    expect(vbs).toContain('WScript.Shell')
    expect(vbs).toContain(', 0, False')

    const unit = buildLinuxSystemdUnit({
      nodePath: '/usr/bin/node',
      cliPath: '/usr/lib/agentweave/cli.mjs',
      watchArgs,
    })
    expect(unit).toContain('After=network-online.target')
    expect(unit).toContain('Restart=on-failure')

    const prevSkip = process.env.AGENTWEAVE_SKIP_OS_AUTOSTART
    process.env.AGENTWEAVE_SKIP_OS_AUTOSTART = '1'
    try {
      for (const platform of ['darwin', 'win32', 'linux'] as const) {
        const enabled = await enableAutostart({
          home,
          repositoryRoot: root,
          platform,
          pollIntervalSec: 30,
        })
        expect(enabled.installed).toBe(true)
        const checked = await getAutostartStatus({ home, repositoryRoot: root, platform })
        expect(checked.installed).toBe(true)
        if (enabled.configPath) expect((await lstat(enabled.configPath)).isFile()).toBe(true)
        if (enabled.launcherPath) expect((await lstat(enabled.launcherPath)).isFile()).toBe(true)

        const disabled = await disableAutostart({ home, repositoryRoot: root, platform })
        expect(disabled.installed).toBe(false)
      }
    } finally {
      if (prevSkip === undefined) delete process.env.AGENTWEAVE_SKIP_OS_AUTOSTART
      else process.env.AGENTWEAVE_SKIP_OS_AUTOSTART = prevSkip
    }

    // Disconnect preserves store/
    const bare = await createBareRemote()
    const dev = await createDevice('disconnect')
    await dev.writeSkill('keep-skill', 'Keep after disconnect')
    await dev.runCli(['remote', 'init', bare, '--apply', '--yes'])
    const disc = JSON.parse((await dev.runCli(['remote', 'disconnect', '--yes', '--json'])).text)
    expect(disc.disconnected).toBe(true)
    expect(await exists(join(dev.store, 'skills', 'keep-skill', 'SKILL.md'))).toBe(true)
    const afterStatus = JSON.parse((await dev.runCli(['remote', 'status', '--json'])).text)
    expect(afterStatus.configured).toBe(false)
  })
})
