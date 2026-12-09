import {
  blockMarkers,
  extractAdapterConfig,
  loadTsModule,
  type UnifiedAdapter,
} from '@agentweave/core'
import type {
  ExternalAdapterConfig,
  ExternalAdapterDiagnostic,
  ExternalMcpVariant,
  ExternalPluginRulesFormat,
  ExternalPluginSpec,
  PluginSupport,
} from '@agentweave/protocol'
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { errorCode, errorMessage } from '../errors.js'
import {
  actualPath,
  checkName,
  object,
  optional,
  validFilePath,
} from './files.js'
import type { ExternalPluginDriver } from './types.js'

export const BUILTIN_TARGET_IDS = new Set([
  'codex',
  'claude',
  'cursor',
  'antigravity',
])

const VALID_MCP_VARIANTS = new Set<ExternalMcpVariant>([
  'standard',
  'codex',
  'claude',
  'cursor',
  'antigravity',
  'opencode',
])

const VALID_PLUGIN_SUPPORTS = new Set<PluginSupport>([
  'full',
  'partial',
  'none',
])

const VALID_RULES_FORMATS = new Set<ExternalPluginRulesFormat>([
  'none',
  'antigravity',
  'cursor-mdc',
])

const ADAPTER_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/
const PRIVATE_DIR_PATTERN = /^\.?[a-z0-9][a-z0-9._-]{0,63}$/
const TS_MODULE_PATTERN = /\.(?:[cm]?ts)$/iu

const ADAPTER_TS_ENTRY_CANDIDATES = [
  './adapter.ts',
  './index.ts',
  './src/adapter.ts',
  './src/index.ts',
  './adapter.mts',
  './index.mts',
]

export type LoadedExternalAdapter = {
  config: ExternalAdapterConfig
  pluginDriver?: ExternalPluginDriver
}

export function hasRuntimePluginDriver(
  driver?: ExternalPluginDriver,
): driver is ExternalPluginDriver & {
  readPlugins: NonNullable<ExternalPluginDriver['readPlugins']>
  planPlugins: NonNullable<ExternalPluginDriver['planPlugins']>
} {
  return Boolean(
    driver &&
    typeof driver.readPlugins === 'function' &&
    typeof driver.planPlugins === 'function',
  )
}

export function adaptersDir(repositoryRoot: string) {
  return join(repositoryRoot, 'adapters')
}

export function expandHomePath(home: string, value: string) {
  const trimmed = value.trim()
  if (trimmed === '~') return resolve(home)
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\'))
    return resolve(home, trimmed.slice(2))
  if (isAbsolute(trimmed)) return resolve(trimmed)
  return resolve(home, trimmed)
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`${label} 必须是非空字符串`)
  return value.trim()
}

function optionalStringList(
  value: unknown,
  label: string,
): string[] | undefined {
  if (value === undefined) return undefined
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== 'string' || !item.trim())
  )
    throw new Error(`${label} 必须是非空字符串列表`)
  const list = [...new Set(value.map((item) => item.trim()))]
  return list.length ? list : undefined
}

export function validateExternalAdapter(input: unknown): ExternalAdapterConfig {
  if (!object(input)) throw new Error('平台插件必须导出配置对象')
  const rawId = optionalString(input.id, '平台 ID')
  if (!rawId || !ADAPTER_ID.test(rawId))
    throw new Error(
      '平台 ID 只能包含小写字母、数字、- 和 _，且需以字母或数字开头',
    )
  const id = checkName(rawId)
  if (BUILTIN_TARGET_IDS.has(id))
    throw new Error(`平台 ID「${id}」为内置平台保留名称`)
  const name = optionalString(input.name, '平台名称')
  if (!name) throw new Error('平台插件缺少平台名称')
  const root = optionalString(input.root, '配置根目录')
  if (!root) throw new Error('平台插件缺少 root 根目录')

  const skills = optionalString(input.skills, 'Skills 目录')
  const usesSharedSkills =
    input.usesSharedSkills === undefined
      ? undefined
      : Boolean(input.usesSharedSkills)
  const flatSkills =
    input.flatSkills === undefined ? undefined : Boolean(input.flatSkills)
  let instructions: string | string[] | undefined
  if (
    input.instructions !== undefined &&
    input.instructions !== null &&
    input.instructions !== ''
  ) {
    if (typeof input.instructions === 'string') {
      instructions = optionalString(input.instructions, '全局指令路径')
    } else if (Array.isArray(input.instructions)) {
      const list = optionalStringList(input.instructions, '全局指令路径列表')
      instructions = list ? (list.length === 1 ? list[0] : list) : undefined
    } else {
      throw new Error('全局指令路径必须是字符串或字符串列表')
    }
  }
  const instructionsBlockId = optionalString(
    input.instructionsBlockId,
    'instructionsBlockId',
  )
  if (instructionsBlockId) {
    blockMarkers(instructionsBlockId)
  }
  const privateDir = optionalString(input.privateDir, 'privateDir')
  if (privateDir && !PRIVATE_DIR_PATTERN.test(privateDir)) {
    throw new Error(`privateDir 必须是合法的目录名：${privateDir}`)
  }
  let instructionsLimit: number | undefined
  if (
    input.instructionsLimit !== undefined &&
    input.instructionsLimit !== null
  ) {
    if (
      typeof input.instructionsLimit !== 'number' ||
      !Number.isInteger(input.instructionsLimit) ||
      input.instructionsLimit <= 0
    )
      throw new Error('instructionsLimit 必须是正整数')
    instructionsLimit = input.instructionsLimit
  }

  let pluginSupport: PluginSupport | undefined
  if (input.pluginSupport !== undefined && input.pluginSupport !== null) {
    if (
      typeof input.pluginSupport !== 'string' ||
      !VALID_PLUGIN_SUPPORTS.has(input.pluginSupport as PluginSupport)
    ) {
      throw new Error('pluginSupport 仅支持 full、partial 或 none')
    }
    pluginSupport = input.pluginSupport as PluginSupport
  }

  const rawEntry = optionalString(input.entry, '插件入口 entry')
  let entry: string | undefined
  if (rawEntry) {
    const normalized = rawEntry.replace(/^\.\//u, '')
    if (!validFilePath(normalized))
      throw new Error(`entry 必须是插件目录内的相对文件路径：${rawEntry}`)
    entry = `./${normalized}`
  }

  let pluginSpec: ExternalPluginSpec | undefined
  if (input.pluginSpec !== undefined && input.pluginSpec !== null) {
    if (!object(input.pluginSpec)) throw new Error('pluginSpec 必须是对象')
    const installDir = optionalString(
      input.pluginSpec.installDir,
      'pluginSpec.installDir',
    )
    if (!installDir) throw new Error('pluginSpec.installDir 不能为空')
    const rawManifestPath = optionalString(
      input.pluginSpec.manifestPath,
      'pluginSpec.manifestPath',
    )
    if (
      rawManifestPath &&
      !validFilePath(rawManifestPath.replace(/^\.\//u, ''))
    ) {
      throw new Error(
        `pluginSpec.manifestPath 必须是相对文件路径：${rawManifestPath}`,
      )
    }
    const rawMcpPath = optionalString(
      input.pluginSpec.mcpPath,
      'pluginSpec.mcpPath',
    )
    if (rawMcpPath && !validFilePath(rawMcpPath.replace(/^\.\//u, ''))) {
      throw new Error(`pluginSpec.mcpPath 必须是相对文件路径：${rawMcpPath}`)
    }
    let mcpVariant: ExternalMcpVariant | undefined
    if (
      input.pluginSpec.mcpVariant !== undefined &&
      input.pluginSpec.mcpVariant !== null
    ) {
      const candidate = input.pluginSpec.mcpVariant as ExternalMcpVariant
      if (!VALID_MCP_VARIANTS.has(candidate)) {
        throw new Error(
          `pluginSpec.mcpVariant 不支持：${String(input.pluginSpec.mcpVariant)}`,
        )
      }
      mcpVariant = candidate
    }
    const rootVariable = optionalString(
      input.pluginSpec.rootVariable,
      'pluginSpec.rootVariable',
    )
    let supportsAgents: boolean | undefined
    if (input.pluginSpec.supportsAgents !== undefined) {
      if (typeof input.pluginSpec.supportsAgents !== 'boolean') {
        throw new Error('pluginSpec.supportsAgents 必须是布尔值')
      }
      supportsAgents = input.pluginSpec.supportsAgents
    }
    let rulesFormat: ExternalPluginRulesFormat | undefined
    if (
      input.pluginSpec.rulesFormat !== undefined &&
      input.pluginSpec.rulesFormat !== null
    ) {
      const candidate = input.pluginSpec
        .rulesFormat as ExternalPluginRulesFormat
      if (!VALID_RULES_FORMATS.has(candidate)) {
        throw new Error(
          `pluginSpec.rulesFormat 仅支持 none、antigravity 或 cursor-mdc`,
        )
      }
      rulesFormat = candidate
    }
    const allowedManifestFields = optionalStringList(
      input.pluginSpec.allowedManifestFields,
      'pluginSpec.allowedManifestFields',
    )
    const specPrivateDir = optionalString(
      input.pluginSpec.privateDir,
      'pluginSpec.privateDir',
    )
    if (specPrivateDir && !PRIVATE_DIR_PATTERN.test(specPrivateDir)) {
      throw new Error(
        `pluginSpec.privateDir 必须是合法的目录名：${specPrivateDir}`,
      )
    }
    let mergeManifest: boolean | undefined
    if (input.pluginSpec.mergeManifest !== undefined) {
      if (typeof input.pluginSpec.mergeManifest !== 'boolean') {
        throw new Error('pluginSpec.mergeManifest 必须是布尔值')
      }
      mergeManifest = input.pluginSpec.mergeManifest
    }
    pluginSpec = {
      installDir,
      ...(rawManifestPath && {
        manifestPath: rawManifestPath.replace(/^\.\//u, ''),
      }),
      ...(rawMcpPath && { mcpPath: rawMcpPath.replace(/^\.\//u, '') }),
      ...(mcpVariant && { mcpVariant }),
      ...(rootVariable && { rootVariable }),
      ...(supportsAgents !== undefined && { supportsAgents }),
      ...(rulesFormat && { rulesFormat }),
      ...(allowedManifestFields && { allowedManifestFields }),
      ...(specPrivateDir && { privateDir: specPrivateDir }),
      ...(mergeManifest !== undefined && { mergeManifest }),
    }
  }

  if (pluginSpec && (!pluginSupport || pluginSupport === 'none')) {
    pluginSupport = 'full'
  }
  if (!entry && pluginSupport === 'partial') {
    throw new Error('pluginSupport 为 partial 时必须在 TS 插件中提供运行时钩子')
  }
  if (!entry && !pluginSpec && pluginSupport === 'full') {
    throw new Error(
      'pluginSupport 为 full 时必须提供 pluginSpec 或在 TS 插件中提供运行时钩子',
    )
  }

  let mcp: ExternalAdapterConfig['mcp']
  if (input.mcp !== undefined && input.mcp !== null) {
    if (!object(input.mcp)) throw new Error('mcp 配置必须是对象')
    const path = optionalString(input.mcp.path, 'MCP 配置文件路径')
    if (!path) throw new Error('mcp.path 不能为空')
    const key = optionalString(input.mcp.key, 'MCP 配置键名') ?? 'mcpServers'
    const format = input.mcp.format ?? 'jsonc'
    if (format !== 'jsonc' && format !== 'toml')
      throw new Error('mcp.format 仅支持 jsonc 或 toml')
    const variant = (input.mcp.variant ?? 'standard') as ExternalMcpVariant
    if (!VALID_MCP_VARIANTS.has(variant))
      throw new Error(`不支持的 MCP 变体：${String(input.mcp.variant)}`)
    mcp = { path, key, format, variant }
  }

  const detectCommands = optionalStringList(
    input.detectCommands,
    'detectCommands',
  )
  const detectPaths = optionalStringList(input.detectPaths, 'detectPaths')
  const npmPackage = optionalString(input.npmPackage, 'npmPackage')
  const npmVersion = optionalString(input.npmVersion, 'npmVersion')

  return {
    id,
    name,
    root,
    ...(skills && { skills }),
    ...(usesSharedSkills !== undefined && { usesSharedSkills }),
    ...(flatSkills !== undefined && { flatSkills }),
    ...(instructions && { instructions }),
    ...(instructionsLimit !== undefined && { instructionsLimit }),
    ...(instructionsBlockId && { instructionsBlockId }),
    ...(privateDir && { privateDir }),
    pluginSupport: pluginSupport ?? 'none',
    ...(pluginSpec && { pluginSpec }),
    ...(entry && { entry }),
    ...(npmPackage && { npmPackage }),
    ...(npmVersion && { npmVersion }),
    ...(mcp && { mcp }),
    ...(detectCommands && { detectCommands }),
    ...(detectPaths && { detectPaths }),
  }
}

function hasAdapterHooks(candidate: Record<string, unknown>): boolean {
  return (
    (typeof candidate.readPlugins === 'function' &&
      typeof candidate.planPlugins === 'function') ||
    typeof candidate.compile === 'function' ||
    typeof candidate.transformOverlay === 'function' ||
    typeof candidate.buildMarketplace === 'function' ||
    typeof candidate.buildInstallPlan === 'function' ||
    typeof candidate.discoverPlugin === 'function'
  )
}

function validateLoadedDriver(
  candidate: Record<string, unknown>,
  entry: string,
  config?: ExternalAdapterConfig,
): ExternalPluginDriver | undefined {
  const hasRuntime =
    typeof candidate.readPlugins === 'function' &&
    typeof candidate.planPlugins === 'function'
  const hasAnyHook = hasAdapterHooks(candidate)
  const needsRuntime =
    config &&
    (config.pluginSupport === 'partial' ||
      (config.pluginSupport === 'full' && !config.pluginSpec))
  if (needsRuntime && !hasRuntime) {
    throw new Error(
      `插件入口 ${entry} 必须导出包含 readPlugins 和 planPlugins 方法的对象`,
    )
  }
  return hasAnyHook ? (candidate as unknown as ExternalPluginDriver) : undefined
}

function packageExportEntry(pkg: Record<string, unknown>): string | undefined {
  const exp = pkg.exports
  if (typeof exp === 'string' && exp.trim()) return exp.trim()
  if (object(exp)) {
    const root = exp['.']
    if (typeof root === 'string' && root.trim()) return root.trim()
    if (object(root)) {
      for (const key of ['default', 'import', 'node', 'types']) {
        if (typeof root[key] === 'string' && root[key].trim()) {
          return root[key].trim()
        }
      }
    }
  }
  if (typeof pkg.main === 'string' && pkg.main.trim()) return pkg.main.trim()
  return undefined
}

async function readPackageNpmMeta(
  folder: string,
): Promise<{
  npmPackage?: string
  npmVersion?: string
  entryCandidate?: string
}> {
  const pkgRaw = await optional(
    (p) => readFile(p, 'utf8'),
    join(folder, 'package.json'),
  )
  if (!pkgRaw) return {}
  const pkg = JSON.parse(pkgRaw.replace(/^\uFEFF/, '')) as Record<
    string,
    unknown
  >
  const entryCandidate = packageExportEntry(pkg)
  const npmPackage =
    typeof pkg.name === 'string' && pkg.name.trim()
      ? pkg.name.trim()
      : undefined
  const npmVersion =
    typeof pkg.version === 'string' && pkg.version.trim()
      ? pkg.version.trim()
      : undefined
  return { npmPackage, npmVersion, entryCandidate }
}

export async function resolveDirectoryAdapterEntry(folder: string): Promise<{
  raw: ExternalAdapterConfig
  entry: string
  candidate: Record<string, unknown>
} | null> {
  const { npmPackage, npmVersion, entryCandidate } =
    await readPackageNpmMeta(folder)
  const candidates = [
    ...(entryCandidate ? [entryCandidate] : []),
    ...ADAPTER_TS_ENTRY_CANDIDATES,
  ]
  const tried = new Set<string>()
  for (const rawCandidate of candidates) {
    const normalized = rawCandidate.replace(/^\.\//u, '')
    if (tried.has(normalized) || !validFilePath(normalized)) continue
    tried.add(normalized)
    if (!TS_MODULE_PATTERN.test(normalized)) continue
    const fullPath = resolve(folder, normalized)
    const info = await optional((p) => stat(p), fullPath)
    if (!info?.isFile()) continue
    const loaded = await loadTsModule<Record<string, unknown>>(fullPath)
    const candidate = (loaded.default ?? loaded) as unknown
    if (!object(candidate)) {
      throw new Error(
        `插件入口 ./${normalized} 必须默认导出 defineAdapter(...) 对象`,
      )
    }
    const extracted = extractAdapterConfig(
      candidate as unknown as UnifiedAdapter,
    )
    if (!extracted) {
      throw new Error(
        `插件入口 ./${normalized} 缺少必需的 id、name 或 root 字段`,
      )
    }
    const entry = `./${normalized}`
    const hooks = hasAdapterHooks(candidate)
    const raw = validateExternalAdapter({
      ...extracted,
      ...(hooks && { entry }),
      ...(npmPackage && !extracted.npmPackage && { npmPackage }),
      ...(npmVersion && !extracted.npmVersion && { npmVersion }),
    })
    return { raw, entry, candidate }
  }
  return null
}

export async function loadExternalAdaptersWithDiagnostics(
  repositoryRoot?: string,
): Promise<{
  adapters: LoadedExternalAdapter[]
  diagnostics: ExternalAdapterDiagnostic[]
}> {
  if (!repositoryRoot) return { adapters: [], diagnostics: [] }
  const dir = adaptersDir(repositoryRoot)
  const entries = await optional(
    (path) => readdir(path, { withFileTypes: true }),
    dir,
  )
  if (!entries) return { adapters: [], diagnostics: [] }
  const loaded: LoadedExternalAdapter[] = []
  const diagnostics: ExternalAdapterDiagnostic[] = []
  const seen = new Set<string>()

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const source = join(dir, entry.name)
    try {
      if (entry.isFile() && TS_MODULE_PATTERN.test(entry.name)) {
        const mod = await loadTsModule<Record<string, unknown>>(source)
        const candidate = (mod.default ?? mod) as unknown
        if (!object(candidate)) {
          throw new Error(
            `插件文件 ${entry.name} 必须默认导出 defineAdapter(...) 对象`,
          )
        }
        const extracted = extractAdapterConfig(
          candidate as unknown as UnifiedAdapter,
        )
        if (!extracted) {
          throw new Error(
            `插件文件 ${entry.name} 缺少必需的 id、name 或 root 字段`,
          )
        }
        const hooks = hasAdapterHooks(candidate)
        const config = validateExternalAdapter({
          ...extracted,
          ...(hooks && { entry: `./${entry.name}` }),
        })
        if (seen.has(config.id)) continue
        seen.add(config.id)
        const pluginDriver = validateLoadedDriver(
          candidate,
          `./${entry.name}`,
          config,
        )
        loaded.push({ config, ...(pluginDriver && { pluginDriver }) })
      } else if (entry.isDirectory() && !entry.name.startsWith('.')) {
        const resolved = await resolveDirectoryAdapterEntry(source)
        if (!resolved) continue
        const config = resolved.raw
        if (seen.has(config.id)) continue
        seen.add(config.id)
        const pluginDriver = validateLoadedDriver(
          resolved.candidate,
          resolved.entry,
          config,
        )
        loaded.push({ config, ...(pluginDriver && { pluginDriver }) })
      }
    } catch (error) {
      diagnostics.push({
        source: entry.name,
        id: entry.isFile()
          ? entry.name.replace(TS_MODULE_PATTERN, '')
          : entry.name,
        error: errorMessage(error),
      })
    }
  }
  return { adapters: loaded, diagnostics }
}

export async function loadExternalAdapters(
  repositoryRoot?: string,
): Promise<LoadedExternalAdapter[]> {
  return (await loadExternalAdaptersWithDiagnostics(repositoryRoot)).adapters
}

export async function readExternalAdapters(
  repositoryRoot?: string,
): Promise<ExternalAdapterConfig[]> {
  return (await loadExternalAdapters(repositoryRoot)).map(
    ({ config }) => config,
  )
}

/**
 * Programmatically persist a pure-TypeScript declarative adapter module under
 * `adapters/<id>/index.ts` (zero JSON adapter files on disk).
 */
export async function saveExternalAdapter(
  repositoryRoot: string,
  input: unknown,
): Promise<ExternalAdapterConfig> {
  const adapter = validateExternalAdapter(input)
  if (adapter.entry) {
    throw new Error('带自定义钩子的 TypeScript 插件请通过目录或 npm 包安装')
  }
  const dir = adaptersDir(repositoryRoot)
  const dest = join(dir, adapter.id)
  await mkdir(dest, { recursive: true, mode: 0o700 })
  await rm(join(dir, `${adapter.id}.ts`), { force: true })
  const tsSource = `import { defineAdapter } from '@agentweave/core'\n\nexport default defineAdapter(${JSON.stringify(adapter, null, 2)})\n`
  await writeFile(join(dest, 'index.ts'), tsSource, { mode: 0o600 })
  return adapter
}

export async function installExternalAdapter(
  repositoryRoot: string,
  sourcePath: string,
): Promise<ExternalAdapterConfig> {
  const resolved = resolve(sourcePath)
  const info = await stat(resolved)
  if (info.isFile()) {
    if (!TS_MODULE_PATTERN.test(resolved)) {
      throw new Error(
        '平台插件必须使用 TypeScript（.ts）编写并默认导出 defineAdapter(...) 对象',
      )
    }
    const loaded = await loadTsModule<Record<string, unknown>>(resolved)
    const candidate = (loaded.default ?? loaded) as unknown
    if (!object(candidate)) {
      throw new Error('TS 平台插件必须默认导出 defineAdapter(...) 对象')
    }
    const extracted = extractAdapterConfig(
      candidate as unknown as UnifiedAdapter,
    )
    if (!extracted) {
      throw new Error('TS 平台插件缺少必需的 id、name 或 root 字段')
    }
    const entryName = 'index.ts'
    const hooks = hasAdapterHooks(candidate)
    const adapter = validateExternalAdapter({
      ...extracted,
      ...(hooks && { entry: `./${entryName}` }),
    })
    validateLoadedDriver(candidate, `./${entryName}`, adapter)

    const dir = adaptersDir(repositoryRoot)
    const dest = join(dir, adapter.id)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tmp = await mkdtemp(join(dir, '.install-'))
    const staged = join(tmp, 'new')
    const backup = join(tmp, 'previous')
    let hasBackup = false
    try {
      await mkdir(staged, { recursive: true, mode: 0o700 })
      await cp(resolved, join(staged, entryName))
      try {
        await rename(dest, backup)
        hasBackup = true
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error
      }
      try {
        await rename(staged, dest)
      } catch (error) {
        if (hasBackup) {
          await rename(backup, dest)
          hasBackup = false
        }
        throw error
      }
      hasBackup = false
      await rm(join(dir, `${adapter.id}.ts`), { force: true })
    } finally {
      if (!hasBackup) await rm(tmp, { recursive: true, force: true })
    }
    return adapter
  }

  if (!info.isDirectory()) {
    throw new Error('平台插件来源必须是 .ts 文件或包含 TypeScript 入口的目录')
  }
  const resolvedEntry = await resolveDirectoryAdapterEntry(resolved)
  if (!resolvedEntry) {
    throw new Error(
      '平台插件目录缺少有效的 TypeScript 入口（如 index.ts / adapter.ts / src/index.ts）',
    )
  }
  const adapter = resolvedEntry.raw
  validateLoadedDriver(resolvedEntry.candidate, resolvedEntry.entry, adapter)

  const dir = adaptersDir(repositoryRoot)
  const dest = join(dir, adapter.id)
  const sourceDir = await realpath(resolved)
  const destDir = await actualPath(dest)
  const inPlace = sourceDir === destDir
  if (
    !inPlace &&
    (sourceDir.startsWith(destDir + sep) || destDir.startsWith(sourceDir + sep))
  ) {
    throw new Error('插件来源目录与安装目录不能互相包含')
  }

  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = await mkdtemp(join(dir, '.install-'))
  const staged = join(tmp, 'new')
  const backup = join(tmp, 'previous')
  let hasBackup = false
  try {
    if (!inPlace) {
      await cp(sourceDir, staged, { recursive: true, verbatimSymlinks: true })
    }
    if (!inPlace) {
      try {
        await rename(dest, backup)
        hasBackup = true
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error
      }
      try {
        await rename(staged, dest)
      } catch (error) {
        if (hasBackup) {
          await rename(backup, dest)
          hasBackup = false
        }
        throw error
      }
      hasBackup = false
    }
    await rm(join(dir, `${adapter.id}.ts`), { force: true })
  } finally {
    if (!hasBackup) await rm(tmp, { recursive: true, force: true })
  }
  return adapter
}

export async function deleteExternalAdapter(
  repositoryRoot: string,
  id: string,
): Promise<void> {
  const cleanId = checkName(id)
  if (BUILTIN_TARGET_IDS.has(cleanId))
    throw new Error(`内置平台「${cleanId}」不可删除`)
  const dir = adaptersDir(repositoryRoot)
  const tsFile = join(dir, `${cleanId}.ts`)
  const folder = join(dir, cleanId)
  let removed = false
  for (const target of [tsFile, folder]) {
    try {
      await rm(target, { recursive: true })
      removed = true
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error
    }
  }
  if (!removed) throw new Error(`未找到外部平台插件：${cleanId}`)
}
