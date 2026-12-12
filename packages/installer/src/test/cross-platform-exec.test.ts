import { buildPluginProject } from '@agentweave/core'
import {
  buildWindowsBatchExecSpec,
  escapeWindowsCmdArg,
  execFileCrossPlatform,
  isWindowsBatchFile,
} from '@agentweave/protocol/node'
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runInstallerCli } from '../index.js'
import { makeTempDir } from './installer-fixture.js'

const FAKE_CODEX_SCRIPT = `const fs = require('node:fs')
const path = require('node:path')
const codexHome = process.env.CODEX_HOME || path.join(process.env.HOME || process.env.USERPROFILE, '.codex')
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
fs.mkdirSync(codexHome, { recursive: true })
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
  const lines = cfgText.split(/\\r?\\n/)
  let inSection = false
  let marketRoot = ''
  for (const line of lines) {
    if (/^\\s*\\[/.test(line)) {
      inSection = line.trim() === '[marketplaces.' + market + ']'
      continue
    }
    if (inSection && line.trim().startsWith('source = ')) {
      marketRoot = JSON.parse(line.trim().slice('source = '.length))
      break
    }
  }
  const srcDir = path.join(marketRoot, 'plugins', name)
  const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, '.codex-plugin/plugin.json'), 'utf8'))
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
} else {
  console.error('unexpected args: ' + JSON.stringify(args))
  process.exit(1)
}
`

describe('cross-platform native CLI execution', () => {
  it('detects Windows batch files and builds safe cmd.exe /d /s /c specs', () => {
    expect(isWindowsBatchFile('C:\\Users\\demo\\codex.CMD', 'win32')).toBe(true)
    expect(isWindowsBatchFile('C:\\Users\\demo\\codex.bat', 'win32')).toBe(true)
    expect(isWindowsBatchFile('C:\\Users\\demo\\codex.exe', 'win32')).toBe(
      false,
    )
    expect(isWindowsBatchFile('/usr/local/bin/codex.cmd', 'linux')).toBe(false)

    const spec = buildWindowsBatchExecSpec(
      'C:\\Users\\John Doe\\AppData\\Local\\pnpm\\codex.CMD',
      ['plugin', 'marketplace', 'add', 'C:\\Users\\John Doe\\.codex\\a&b'],
      'C:\\Windows\\System32\\cmd.exe',
    )
    expect(spec.file).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(spec.windowsVerbatimArguments).toBe(true)
    expect(spec.args.slice(0, 3)).toEqual(['/d', '/s', '/c'])
    expect(spec.args[3]).toContain(
      '"C:\\Users\\John Doe\\AppData\\Local\\pnpm\\codex.CMD"',
    )
    expect(spec.args[3]).toContain('^^^&')

    expect(() => escapeWindowsCmdArg('bad\nline')).toThrow('换行符')
    expect(() =>
      buildWindowsBatchExecSpec('C:\\bad"path\\codex.cmd', ['plugin']),
    ).toThrow('非法字符')
  })

  it.skipIf(process.platform !== 'win32')(
    'executes a Windows .cmd shim with spaces and shell metacharacters intact',
    async () => {
      const dir = await makeTempDir()
      const shimDir = join(dir, 'dir with spaces (x86) & more')
      await mkdir(shimDir, { recursive: true })
      const scriptPath = join(shimDir, 'echo-args.cjs')
      const cmdPath = join(shimDir, 'my tool.CMD')
      await writeFile(
        scriptPath,
        'console.log(JSON.stringify(process.argv.slice(2)))\n',
      )
      await writeFile(
        cmdPath,
        `@echo off\r\n"${process.execPath}" "%~dp0echo-args.cjs" %*\r\n`,
      )

      const inputArgs = [
        'plugin',
        'marketplace',
        'add',
        'C:\\Users\\John Doe (test)\\.codex\\plugins\\agentweave-demo-1234',
        'a&b|c<d>e^f%PATH%!OS!',
        'quote"inside',
        'trailing\\',
        '中文路径\\测试',
      ]

      const { stdout } = await execFileCrossPlatform(cmdPath, inputArgs, {
        cwd: dir,
      })
      expect(JSON.parse(stdout.trim())).toEqual(inputArgs)
    },
  )

  it('installs and uninstalls a Codex native plugin via platform shim (including .cmd on Windows and spaces in home)', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    const home = join(dir, 'user home (win)')
    await mkdir(join(home, '.codex'), { recursive: true })

    if (process.platform === 'win32') {
      const pnpmDir = join(home, 'AppData/Local/pnpm')
      await mkdir(pnpmDir, { recursive: true })
      const scriptPath = join(pnpmDir, 'codex-fake.cjs')
      const cmdPath = join(pnpmDir, 'codex.CMD')
      await writeFile(scriptPath, FAKE_CODEX_SCRIPT)
      await writeFile(
        cmdPath,
        `@echo off\r\n"${process.execPath}" "%~dp0codex-fake.cjs" %*\r\n`,
      )
    } else {
      const binDir = join(home, '.local/bin')
      await mkdir(binDir, { recursive: true })
      const binPath = join(binDir, 'codex')
      await writeFile(binPath, `#!/usr/bin/env node\n${FAKE_CODEX_SCRIPT}`)
      await chmod(binPath, 0o755)
    }

    await mkdir(join(repo, 'agentweave/skills/review'), { recursive: true })
    await writeFile(
      join(repo, 'agentweave/plugin.json'),
      JSON.stringify({
        name: 'win-kit',
        version: '1.0.0',
        description: 'Cross-platform shim test',
      }),
    )
    await writeFile(
      join(repo, 'agentweave/skills/review/SKILL.md'),
      '---\nname: review\ndescription: Review code\n---\n\nCheck diffs.\n',
    )

    await buildPluginProject({ from: repo, targets: ['codex'] })

    const installed = await runInstallerCli({
      argv: [repo, '--all', '--yes', '--json'],
      home,
      interactive: false,
      log: () => {},
    })
    expect(installed?.results).toHaveLength(1)
    expect(installed?.results[0]?.targetId).toBe('codex')

    const markets = await readdir(
      join(home, '.codex/plugins/agentweave-marketplaces'),
    )
    expect(markets).toHaveLength(1)
    const configAfterInstall = await readFile(
      join(home, '.codex/config.toml'),
      'utf8',
    )
    expect(configAfterInstall).toContain(`win-kit@${markets[0]}`)

    // Uninstall via the same .cmd / executable shim
    await runInstallerCli({
      argv: ['uninstall', 'win-kit', '--all', '--yes', '--json'],
      home,
      interactive: false,
      log: () => {},
    })

    const configAfterUninstall = await readFile(
      join(home, '.codex/config.toml'),
      'utf8',
    )
    expect(configAfterUninstall).not.toContain(`win-kit@${markets[0]}`)
  })
})
