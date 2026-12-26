import type { SyncNotice } from '@agentweave/protocol'
import type { ParseError } from 'jsonc-parser'
import { errorMessage } from '../../errors.js'
import type { NativeTarget, PluginEntry, PluginLocation } from '../types.js'
import { readFile, readdir } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'
import {
  MissingPluginSkillsError,
  pluginFromFilesWithSpec,
  readPlugin,
} from '../../central/plugin/plugin.js'
import { hasRuntimePluginDriver } from '../external/external.js'
import {
  assertParents,
  checkName,
  fingerprint,
  object,
  optional,
  pathState,
  readTree,
} from '../files.js'
import { safeNativeId } from './plugin-install.js'
import { attachManagedCodexAgents, readCodexAgentsDir } from './codex-agents.js'
import {
  codexBuiltinMarkets,
  isCodexBuiltinMarket,
  codexBundledPackages,
  type CodexBuiltinMarket,
} from '../builtin/codex-bundled.js'

export { convertPlugin, planPlugins } from './plugin-plan.js'
export { applyPluginOperations } from './plugin-install.js'

type InventoryRecord = Pick<PluginEntry, 'path' | 'nativeId' | 'managedBy'> & {
  enabled: boolean
  bundledPath?: string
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
      if (entry.name.startsWith('.')) continue
      if (entry.isSymbolicLink()) {
        warnings.push(
          target.name +
            ' 的插件入口 ' +
            entry.name +
            ' 是未核验的链接，已跳过。请检查链接目标。',
        )
        continue
      }
      if (entry.isDirectory())
        records.push({ path: join(root, entry.name), enabled: true })
    }
  }
  return { records, warnings, builtins }
}

function stripIdenticalCodexCompatManifest(
  resource: Awaited<ReturnType<typeof readPlugin>>,
  kind: PluginLocation['kind'],
) {
  if (
    kind !== 'codex' ||
    !resource?.files ||
    !Object.hasOwn(resource.files, 'plugin.json') ||
    !Object.hasOwn(resource.files, '.codex-plugin/plugin.json') ||
    resource.files['plugin.json'] !==
      resource.files['.codex-plugin/plugin.json']
  ) {
    return resource
  }
  const files = { ...resource.files }
  delete files['.codex-plugin/plugin.json']
  const modes = resource.modes ? { ...resource.modes } : undefined
  if (modes) delete modes['.codex-plugin/plugin.json']
  return {
    ...resource,
    files,
    ...(modes && Object.keys(modes).length ? { modes } : { modes: undefined }),
  }
}

// Some built-in install caches omit the Skills shipped in the desktop bundle.
async function readInstalledPlugin(
  home: string,
  record: InventoryRecord,
  pluginLocation: PluginLocation,
  validate: boolean,
) {
  if (pluginLocation.kind === 'custom') {
    const { files, modes } = await readTree(record.path, {
      maxFiles: Infinity,
    })
    return {
      path: record.path,
      resource: pluginFromFilesWithSpec(
        files,
        modes,
        pluginLocation.spec,
        validate,
      ),
    }
  }
  const options = { format: pluginLocation.kind, validate }
  try {
    return {
      path: record.path,
      resource: stripIdenticalCodexCompatManifest(
        await readPlugin(record.path, options),
        pluginLocation.kind,
      ),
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
  managedBy?: PluginEntry['managedBy']
}

export async function readPlugins(
  target: NativeTarget,
  { validate = false } = {},
) {
  if (hasRuntimePluginDriver(target.pluginDriver)) {
    const external = await target.pluginDriver.readPlugins({
      target,
      home: target.home,
      validate,
      helpers: { pathState, fingerprint, readTree },
    })
    return {
      entries: external.entries,
      warnings: external.warnings,
      warningSources: external.warningSources ?? ([] as PluginWarningSource[]),
      unavailable: external.unavailable ?? new Set<string>(),
      unreadableProtected: external.unreadableProtected ?? ([] as SyncNotice[]),
      state: external.state,
      kind: 'external' as const,
    }
  }
  if (!target.plugin) throw new Error(`${target.name} 不支持完整插件`)
  const pluginLocation = target.plugin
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
  const codexAgentFiles =
    pluginLocation.kind === 'codex' && records.length
      ? await readCodexAgentsDir(pluginLocation.root)
      : []
  for (const record of records.sort((a, b) => sorted(a.path, b.path))) {
    try {
      const { resource, path } = await readInstalledPlugin(
        target.home,
        record,
        pluginLocation,
        validate,
      )
      if (resource) {
        checkName(resource.id)
        let hydrated =
          pluginLocation.kind === 'codex'
            ? attachManagedCodexAgents(resource, codexAgentFiles)
            : resource
        if (
          pluginLocation.kind === 'codex' &&
          hydrated.format === 'portable' &&
          !hydrated.sourceFormat
        ) {
          hydrated = { ...hydrated, sourceFormat: 'codex' }
        }
        entries.push({
          ...record,
          path,
          expected: await pathState(path),
          resource: hydrated,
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
      if (validate || record.managedBy !== 'builtin') warnings.push(warning)
      if (validate)
        warningSources.push({
          warning,
          pluginRoot: record.path,
          builtin: record.managedBy === 'builtin',
          ...(record.managedBy && { managedBy: record.managedBy }),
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
