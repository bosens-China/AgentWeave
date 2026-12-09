import type { Resource } from '@agentweave/protocol'
import { posix } from 'node:path'
import { object, validFilePath } from '../files.js'

// The launcher gives each detached stdio process the package working directory
// even when the destination client has no cwd field in its native MCP schema.
const launcher = [
  "const { spawn } = require('node:child_process')",
  "const { resolve } = require('node:path')",
  'const [cwd, command, ...args] = process.argv.slice(2)',
  "const child = spawn(command, args, { cwd: resolve(__dirname, cwd), stdio: 'inherit' })",
  "child.on('error', error => { console.error(error.message); process.exitCode = 1 })",
  "for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal))",
  "child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0) })",
].join('\n')
export const runtimeLauncherVersion = 1
const launcherFile = '.agentweave-launch.cjs'

export function runtimeTree(plugin: Resource) {
  if (Object.hasOwn(plugin.files ?? {}, launcherFile))
    throw new Error('插件运行文件重名 ' + launcherFile)
  return {
    files: {
      ...plugin.files,
      [launcherFile]: Buffer.from(launcher).toString('base64'),
    },
    modes: plugin.modes ?? {},
  }
}

function ancestors(directory: string) {
  const parents = [directory]
  while (directory !== '.') {
    directory = posix.dirname(directory)
    parents.push(directory)
  }
  return parents
}

// Preserve paths within the package. A detached service receives an immutable
// absolute root; a native package can use its client's plugin-root variable.
export function relocateServer(
  plugin: Resource,
  item: Resource,
  root?: string,
) {
  const config = item.config
  if (item.kind !== 'mcp' || typeof config?.command !== 'string') return item
  const files = plugin.files ?? {}
  let cwd = '.'
  let used = false
  const packageDirs = new Set<string>()
  for (const settings of Object.values(
    object(config.options) ? config.options : {},
  )) {
    if (!object(settings) || settings.cwd === undefined) continue
    if (typeof settings.cwd !== 'string') throw new Error('无效的插件工作目录')
    const path =
      settings.cwd
        .replace(/^\$\{(?:CLAUDE_|CURSOR_|COPILOT_)?PLUGIN_ROOT\}(?:\/|$)/, '')
        .replace(/^\.\//, '')
        .replace(/\/$/, '') || '.'
    if (
      path !== '.' &&
      (!validFilePath(path) ||
        !Object.keys(files).some((p) => p.startsWith(path + '/')))
    )
      throw new Error('找不到包内工作目录 ' + settings.cwd)
    cwd = path
    used = true
  }
  function relocate(value: string) {
    if (/^\$\{(?:CLAUDE_|CURSOR_|COPILOT_)?PLUGIN_ROOT\}$/.test(value)) {
      if (!root) throw new Error('需要独立分发包内运行目录')
      used = true
      return root
    }
    const relative = value
      .replace(/^\$\{(?:CLAUDE_|CURSOR_|COPILOT_)?PLUGIN_ROOT\}\//, '')
      .replace(/^\.\//, '')
    const isReference =
      value !== relative ||
      Object.hasOwn(files, value) ||
      /^[\w.-]+\.(?:c?js|mjs|ts|py|sh)$/i.test(value) ||
      /^(?![-/$~{]|[a-z]+:)[\w.-]+\/.*\.(?:js|cjs|mjs|ts|py|sh)$/i.test(value)
    if (!isReference) return value
    const path = value.startsWith('$') ? relative : posix.join(cwd, relative)
    if (!validFilePath(path) || !Object.hasOwn(files, path))
      throw new Error('找不到包内运行文件 ' + value)
    if (!root) throw new Error('需要独立分发包内运行文件 ' + relative)
    used = true
    packageDirs.add(posix.dirname(path))
    return root + '/' + path
  }
  const command = relocate(config.command)
  const args = (config.args as string[] | undefined)?.map(relocate)
  const env = object(config.env)
    ? Object.fromEntries(
        Object.entries(config.env).map(([key, value]) => [
          key,
          relocate(String(value)),
        ]),
      )
    : undefined
  if (!used) return item
  if (!root) throw new Error('需要独立分发包内运行文件')
  runtimeTree(plugin)
  packageDirs.add(cwd)
  const manifests = new Set<string>()
  for (const directory of packageDirs) {
    for (const parent of ancestors(directory)) {
      const manifest = posix.join(parent, 'package.json')
      if (Object.hasOwn(files, manifest)) {
        manifests.add(manifest)
        break
      }
    }
  }
  for (const path of manifests) {
    const manifest = JSON.parse(Buffer.from(files[path], 'base64').toString())
    for (const dep of Object.keys(manifest.dependencies ?? {})) {
      if (
        !ancestors(posix.dirname(path)).some((dir) =>
          Object.hasOwn(
            files,
            posix.join(dir, 'node_modules', dep, 'package.json'),
          ),
        )
      )
        throw new Error('运行目录缺少依赖 ' + dep)
    }
  }
  const options = Object.fromEntries(
    Object.entries(object(config.options) ? config.options : {})
      .map(([id, settings]) => {
        if (!object(settings)) return [id, settings]
        const { cwd: _cwd, ...rest } = settings
        return [id, rest]
      })
      .filter(([, v]) => object(v) && Object.keys(v).length),
  )
  return {
    ...item,
    config: {
      ...config,
      options,
      command: process.execPath,
      args: [root + '/' + launcherFile, cwd, command, ...(args ?? [])],
      ...(env && { env }),
    },
  }
}
