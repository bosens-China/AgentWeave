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

const NATIVE_ROOT_VAR_EXACT = /^\$\{(?:CLAUDE_|CURSOR_)?PLUGIN_ROOT\}$/
const NATIVE_ROOT_VAR_PREFIX = /^\$\{(?:CLAUDE_|CURSOR_)?PLUGIN_ROOT\}\//
const ANY_ROOT_VAR_EXACT = /^\$\{(?:CLAUDE_|CURSOR_|COPILOT_)?PLUGIN_ROOT\}$/
const ANY_ROOT_VAR_PREFIX = /^\$\{(?:CLAUDE_|CURSOR_|COPILOT_)?PLUGIN_ROOT\}\//

function hasPathOrDir(files: Record<string, string>, path: string): boolean {
  return (
    Object.hasOwn(files, path) ||
    Object.keys(files).some((p) => p.startsWith(path + '/'))
  )
}

function hasNativePathOrDir(
  nativeFiles: ReadonlySet<string>,
  path: string,
): boolean {
  if (nativeFiles.has(path)) return true
  const prefix = path + '/'
  for (const file of nativeFiles) {
    if (file.startsWith(prefix)) return true
  }
  return false
}

// Preserve paths within the package. A detached service receives an immutable
// absolute root; a native package can use its client's plugin-root variable.
export function relocateServer(
  plugin: Resource,
  item: Resource,
  root?: string,
  options?: { nativeRootVariable?: string; nativeFiles?: ReadonlySet<string> },
) {
  const config = item.config
  if (item.kind !== 'mcp' || typeof config?.command !== 'string') return item
  const files = plugin.files ?? {}
  let cwd = '.'
  let used = false
  let needsLauncher = false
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
    needsLauncher = true
  }
  function relocate(value: string) {
    if (ANY_ROOT_VAR_EXACT.test(value)) {
      if (!root && !options?.nativeRootVariable)
        throw new Error('需要独立分发包内运行目录')
      used = true
      if (!NATIVE_ROOT_VAR_EXACT.test(value)) needsLauncher = true
      return root ?? value
    }
    if (ANY_ROOT_VAR_PREFIX.test(value)) {
      const relative = value.replace(ANY_ROOT_VAR_PREFIX, '')
      if (!validFilePath(relative) || !hasPathOrDir(files, relative))
        throw new Error('找不到包内运行文件 ' + value)
      if (!root && !options?.nativeRootVariable)
        throw new Error('需要独立分发包内运行文件 ' + relative)
      used = true
      if (
        !NATIVE_ROOT_VAR_PREFIX.test(value) ||
        (options?.nativeFiles &&
          !hasNativePathOrDir(options.nativeFiles, relative))
      ) {
        needsLauncher = true
      }
      packageDirs.add(posix.dirname(relative))
      return root ? root + '/' + relative : value
    }
    const relative = value.replace(/^\.\//, '')
    const isReference =
      value !== relative ||
      Object.hasOwn(files, value) ||
      /^[\w.-]+\.(?:c?js|mjs|ts|py|sh)$/i.test(value) ||
      /^(?![-/$~{]|[a-z]+:)[\w.-]+\/.*\.(?:js|cjs|mjs|ts|py|sh)$/i.test(value)
    if (!isReference) return value
    const path = posix.join(cwd, relative)
    if (!validFilePath(path) || !Object.hasOwn(files, path))
      throw new Error('找不到包内运行文件 ' + value)
    if (!root) throw new Error('需要独立分发包内运行文件 ' + relative)
    used = true
    needsLauncher = true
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
  if (options?.nativeRootVariable && !needsLauncher) return item
  if (!root) throw new Error('需要独立分发包内运行文件')
  runtimeTree(plugin)
  const cleanedOptions = Object.fromEntries(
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
      options: cleanedOptions,
      command: process.execPath,
      args: [root + '/' + launcherFile, cwd, command, ...(args ?? [])],
      ...(env && { env }),
    },
  }
}
