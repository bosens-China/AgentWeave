import type { SyncNotice } from '@agentweave/protocol'
import type { ParseError } from 'jsonc-parser'
import { errorMessage } from '../errors.js'
import type { NativePluginKind, NativeTarget, PluginEntry } from './types.js'
import { readFile, readdir } from 'node:fs/promises'
import { basename, isAbsolute, join, relative } from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'
import { MissingPluginSkillsError, readPlugin } from '../central/plugin.js'
import {
  assertParents,
  checkName,
  object,
  optional,
  pathState,
  validFilePath,
} from './files.js'
import { executable, runNative, safeNativeId } from './plugin-install.js'
import { readPiPlugins } from './pi-plugins.js'

export { convertPlugin, planPlugins } from './plugin-plan.js'
export { applyPluginOperations } from './plugin-install.js'

type InventoryRecord = Pick<PluginEntry, 'path' | 'nativeId' | 'managedBy'> & {
  enabled: boolean
  bundledPath?: string
}

const codexBuiltinMarkets = [
  'openai-bundled',
  'openai-primary-runtime',
] as const
type CodexBuiltinMarket = (typeof codexBuiltinMarkets)[number]
const isCodexBuiltinMarket = (market: string): market is CodexBuiltinMarket =>
  (codexBuiltinMarkets as readonly string[]).includes(market)

// Codex materializes its bundled/runtime marketplaces under CODEX_HOME or ~/.cache/codex-runtimes.
// A user marketplace with the same name but a different configured source is a regular marketplace.
async function codexBundledPackages(
  market: CodexBuiltinMarket,
  root: string,
  home: string,
  marketplaces: unknown,
): Promise<Map<string, string> | null> {
  const defaultDirectory =
    market === 'openai-primary-runtime'
      ? join(
          home,
          '.cache',
          'codex-runtimes',
          'codex-primary-runtime',
          'plugins',
          market,
        )
      : join(root, '.tmp', 'bundled-marketplaces', market)
  let directory = defaultDirectory
  const registration = object(marketplaces) ? marketplaces[market] : undefined
  if (registration !== undefined) {
    if (!object(registration) || typeof registration.source !== 'string')
      return null
    if (
      registration.source_type !== 'local' ||
      !isAbsolute(registration.source)
    )
      return new Map()
    const trusted = [
      defaultDirectory,
      join(root, '.tmp', 'bundled-marketplaces', market),
    ]
    if (process.platform === 'darwin') {
      for (const parent of ['/Applications', join(home, 'Applications')]) {
        for (const app of ['ChatGPT.app', 'Codex.app'])
          trusted.push(join(parent, app, 'Contents/Resources/plugins', market))
      }
    }
    const source = registration.source
    const match = trusted.find((path) => relative(source, path) === '')
    if (!match) return new Map()
    directory = match
  }
  const catalogPath = join(directory, '.agents', 'plugins', 'marketplace.json')
  try {
    const catalog: unknown = JSON.parse(await readFile(catalogPath, 'utf8'))
    if (
      !object(catalog) ||
      catalog.name !== market ||
      !Array.isArray(catalog.plugins)
    )
      return null
    const packages = new Map<string, string>()
    for (const entry of catalog.plugins) {
      if (!object(entry) || typeof entry.name !== 'string') return null
      if (
        object(entry.source) &&
        entry.source.source === 'local' &&
        typeof entry.source.path === 'string'
      ) {
        const path = entry.source.path.replace(/^\.\//, '')
        if (!validFilePath(path)) return null
        packages.set(entry.name, join(directory, path))
      }
    }
    return packages
  } catch {
    return null
  }
}

const sorted = (a: string, b: string) =>
  a.localeCompare(b, 'en', { numeric: true })

async function readInventory(target: NativeTarget) {
  if (!target.plugin) throw new Error(`${target.name} 不支持完整插件`)
  const { kind, root } = target.plugin
  const records: InventoryRecord[] = []
  const builtins = new Set<string>()
  const warnings: string[] = []
  if (kind === 'codex') {
    const contents = await optional(readFile, join(root, 'config.toml'))
    const parsed = contents ? parseToml(contents.toString()) : {}
    const installed = object(parsed.plugins) ? parsed.plugins : {}
    const bundledByMarket = new Map<
      CodexBuiltinMarket,
      Map<string, string> | null
    >()
    for (const market of codexBuiltinMarkets) {
      if (Object.keys(installed).some((id) => id.endsWith('@' + market))) {
        bundledByMarket.set(
          market,
          await codexBundledPackages(
            market,
            root,
            target.home,
            parsed.marketplaces,
          ),
        )
      }
    }
    for (const [nativeId, data] of Object.entries(installed)) {
      try {
        const [id, market] = safeNativeId(nativeId)
        const cache = join(root, 'plugins/cache', market, id)
        const versions = await optional(
          (path) => readdir(path, { withFileTypes: true }),
          cache,
        )
        const latest = versions
          ?.filter((item) => item.isDirectory() && !item.name.startsWith('.'))
          .map((item) => item.name)
          .sort(sorted)
          .at(-1)
        if (!latest) throw new Error('插件缺少本机缓存，无法读取已安装内容')
        let managedBy: InventoryRecord['managedBy']
        let bundledPath: string | undefined
        if (isCodexBuiltinMarket(market)) {
          const bundled = bundledByMarket.get(market)
          bundledPath = bundled?.get(id)
          if (bundledPath) managedBy = 'builtin'
          else if (!bundled) managedBy = 'unverified-bundle'
        }
        records.push({
          nativeId,
          managedBy,
          bundledPath,
          path: join(cache, latest),
          enabled: !object(data) || data.enabled !== false,
        })
      } catch (error) {
        warnings.push(
          `${target.name} 的插件 ${nativeId}：${errorMessage(error)}`,
        )
      }
    }
  } else if (kind === 'copilot') {
    const raw = await optional(readFile, join(root, 'config.json'))
    const errors: ParseError[] = []
    const config = raw
      ? parseJsonc(raw.toString(), errors, { allowTrailingComma: true })
      : {}
    if (
      errors.length ||
      !object(config) ||
      (config.installedPlugins !== undefined &&
        !Array.isArray(config.installedPlugins))
    )
      throw new Error('Copilot 插件安装记录无法读取')
    for (const entry of config.installedPlugins ?? []) {
      if (
        !object(entry) ||
        typeof entry.cache_path !== 'string' ||
        typeof entry.name !== 'string'
      )
        throw new Error('Copilot 插件安装记录缺少路径或名称')
      const base = join(root, 'installed-plugins')
      if (
        !isAbsolute(entry.cache_path) ||
        !validFilePath(relative(base, entry.cache_path).split('\\\\').join('/'))
      )
        throw new Error('Copilot 插件缓存位于配置目录之外')
      await assertParents(target.home, join(entry.cache_path, 'plugin.json'))
      records.push({
        nativeId: entry.marketplace
          ? entry.name + '@' + entry.marketplace
          : entry.name,
        path: entry.cache_path,
        enabled: entry.enabled !== false,
      })
    }
    const bin = await executable(target)
    if (bin) {
      const list = await runNative(target, bin, ['list', '--json'])
      for (const item of list.trim() ? JSON.parse(list) : []) {
        if (!object(item) || typeof item.name !== 'string') continue
        if (item.source === 'builtin') {
          // Built-ins have no filesystem payload exposed by Copilot.
          builtins.add(item.name)
        }
        if (item.source !== 'live' || typeof item.rootPath !== 'string')
          continue
        const existing = records.find((entry) => entry.path === item.rootPath)
        if (existing) existing.enabled = item.enabled !== false
        else
          records.push({
            nativeId: item.name + '@' + item.marketplace,
            path: item.rootPath,
            enabled: item.enabled !== false,
          })
      }
    }
  } else if (kind === 'claude') {
    const contents = await optional(
      readFile,
      join(root, 'plugins/installed_plugins.json'),
    )
    const registry: unknown = contents ? JSON.parse(contents.toString()) : {}
    if (!object(registry)) throw new Error('Claude Code 插件清单格式无效')
    const settingsContents = await optional(
      readFile,
      join(root, 'settings.json'),
    )
    const settingsErrors: ParseError[] = []
    const settings = settingsContents
      ? parseJsonc(settingsContents.toString(), settingsErrors, {
          allowTrailingComma: true,
        })
      : {}
    if (!object(settings) || settingsErrors.length)
      throw new Error('Claude Code 的全局设置格式无效')
    if (registry.plugins !== undefined && !object(registry.plugins))
      throw new Error('Claude Code 插件清单格式无效')
    for (const [nativeId, versions] of Object.entries(registry.plugins ?? {})) {
      try {
        const [, market] = safeNativeId(nativeId)
        if (!Array.isArray(versions)) throw new Error('插件安装记录格式无效')
        const user = versions.find(
          (item: unknown): item is Record<string, unknown> =>
            object(item) && item.scope === 'user',
        )
        if (!user) continue
        if (
          typeof user.installPath !== 'string' ||
          !isAbsolute(user.installPath)
        )
          throw new Error('插件缓存路径无效')
        records.push({
          nativeId,
          path: user.installPath,
          enabled:
            !object(settings.enabledPlugins) ||
            settings.enabledPlugins[nativeId] !== false,
          managedBy:
            market === 'builtin'
              ? 'builtin'
              : market === 'synced'
                ? 'account'
                : undefined,
        })
      } catch (error) {
        warnings.push(
          `${target.name} 的插件 ${nativeId}：${errorMessage(error)}`,
        )
      }
    }
  } else {
    const directory = await optional(
      (path) => readdir(path, { withFileTypes: true }),
      root,
    )
    for (const entry of directory ?? []) {
      if (!entry.name.startsWith('.') && entry.isDirectory())
        records.push({ path: join(root, entry.name), enabled: true })
    }
  }
  return { records, warnings, builtins }
}

// Some built-in install caches omit the Skills shipped in the desktop bundle.
async function readInstalledPlugin(
  home: string,
  record: InventoryRecord,
  kind: Exclude<NativePluginKind, 'pi'>,
  validate: boolean,
) {
  const options = { format: kind, validate }
  try {
    return {
      path: record.path,
      resource: await readPlugin(record.path, options),
    }
  } catch (error) {
    if (!(error instanceof MissingPluginSkillsError) || !record.bundledPath)
      throw error
    await assertParents(home, join(record.bundledPath, 'plugin.json'))
    let versioned = false
    for (const file of ['plugin.json', '.codex-plugin/plugin.json']) {
      const readManifest = (directory: string) =>
        optional((path) => readFile(path), join(directory, file))
      const [installed, shipped] = await Promise.all([
        readManifest(record.path),
        readManifest(record.bundledPath),
      ])
      if (!installed && !shipped) continue
      if (!installed || !shipped || !installed.equals(shipped)) throw error
      const manifest: unknown = JSON.parse(
        installed.toString('utf8').replace(/^\uFEFF/, ''),
      )
      if (
        object(manifest) &&
        typeof manifest.version === 'string' &&
        manifest.version &&
        manifest.name === record.nativeId?.split('@')[0]
      )
        versioned = true
    }
    if (!versioned) throw error
    return {
      path: record.bundledPath,
      resource: await readPlugin(record.bundledPath, options),
    }
  }
}

type PluginWarningSource = {
  warning: string
  pluginRoot: string
  builtin?: boolean
}

export async function readPlugins(
  target: NativeTarget,
  { validate = false } = {},
) {
  if (!target.plugin) throw new Error(`${target.name} 不支持完整插件`)
  const { kind } = target.plugin
  if (kind === 'pi')
    return {
      ...(await readPiPlugins(target)),
      kind: 'pi' as const,
      warningSources: [] as PluginWarningSource[],
    }
  const { records, warnings, builtins } = await readInventory(target)
  const warningSources: PluginWarningSource[] = []
  const entries: PluginEntry[] = []
  const unavailable = new Set([...builtins].map((id) => id.toLowerCase()))
  const unreadableProtected: SyncNotice[] = [...builtins].map((name) => ({
    reason: 'protected',
    management: 'builtin',
    kind: 'plugin',
    name,
    key: 'plugin:' + name,
    path: target.plugin!.root,
  }))
  for (const record of records.sort((a, b) => sorted(a.path, b.path))) {
    try {
      const { resource, path } = await readInstalledPlugin(
        target.home,
        record,
        kind,
        validate,
      )
      if (resource) {
        checkName(resource.id)
        entries.push({
          ...record,
          path,
          expected: await pathState(path),
          resource,
        })
      } else if (record.nativeId) throw new Error('无法识别插件清单')
    } catch (error) {
      if (record.managedBy && record.nativeId) {
        const name = record.nativeId.split('@')[0]
        unreadableProtected.push({
          kind: 'plugin',
          key: `plugin:${name}`,
          name,
          path: record.path,
          reason: 'protected',
          management: record.managedBy,
        })
      }
      if (record.nativeId)
        unavailable.add(record.nativeId.split('@')[0].toLowerCase())
      const warning = `${target.name} 的插件 ${record.nativeId ?? basename(record.path)}（${record.path}）：${errorMessage(error)}`
      warnings.push(warning)
      if (validate)
        warningSources.push({
          warning,
          pluginRoot: record.path,
          builtin: record.managedBy === 'builtin',
        })
    }
  }
  for (const message of warnings) {
    // A stale or disabled native installation still owns its registry identity.
    const token = message.match(/插件 ([a-zA-Z0-9_.-]+)@/)?.[1]
    if (token) unavailable.add(token.toLowerCase())
  }
  return {
    entries,
    warnings,
    warningSources,
    unavailable,
    unreadableProtected,
    kind: 'native' as const,
  }
}
