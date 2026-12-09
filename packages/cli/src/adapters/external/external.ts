import {
  extractAdapterConfig,
  loadTsModule,
  type UnifiedAdapter,
} from '@agentweave/core'
import type {
  ExternalAdapterConfig,
  ExternalAdapterDiagnostic,
} from '@agentweave/protocol'
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { extname, isAbsolute, join, resolve, sep } from 'node:path'
import { errorCode, errorMessage } from '../../errors.js'
import { actualPath, checkName, object, optional } from '../files.js'
import type { ExternalPluginDriver } from '../types.js'
import {
  BUILTIN_TARGET_IDS,
  validateExternalAdapter,
} from './external-validation.js'
export {
  BUILTIN_TARGET_IDS,
  validateExternalAdapter,
} from './external-validation.js'
import {
  ADAPTER_MODULE_PATTERN,
  hasAdapterHooks,
  isAdapterModuleFile,
  resolveDirectoryAdapterEntry,
} from './external-package.js'
export { resolveDirectoryAdapterEntry } from './external-package.js'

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
      if (entry.isFile() && isAdapterModuleFile(entry.name)) {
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
          ? entry.name.replace(ADAPTER_MODULE_PATTERN, '')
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
    if (!isAdapterModuleFile(resolved)) {
      throw new Error(
        '平台插件必须使用 TypeScript / JavaScript（.ts / .mts / .js / .mjs）编写并默认导出 defineAdapter(...) 对象',
      )
    }
    const loaded = await loadTsModule<Record<string, unknown>>(resolved)
    const candidate = (loaded.default ?? loaded) as unknown
    if (!object(candidate)) {
      throw new Error('平台插件必须默认导出 defineAdapter(...) 对象')
    }
    const extracted = extractAdapterConfig(
      candidate as unknown as UnifiedAdapter,
    )
    if (!extracted) {
      throw new Error('平台插件缺少必需的 id、name 或 root 字段')
    }
    const ext = extname(resolved).toLowerCase()
    const entryName = `index${ext}`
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
      for (const staleExt of ['.ts', '.mts', '.js', '.mjs']) {
        await rm(join(dir, `${adapter.id}${staleExt}`), { force: true })
      }
    } finally {
      if (!hasBackup) await rm(tmp, { recursive: true, force: true })
    }
    return adapter
  }

  if (!info.isDirectory()) {
    throw new Error(
      '平台插件来源必须是 TypeScript / JavaScript 文件或包含插件入口的目录',
    )
  }
  const resolvedEntry = await resolveDirectoryAdapterEntry(resolved)
  if (!resolvedEntry) {
    throw new Error(
      '平台插件目录缺少有效的入口文件（如 package.json exports/main、index.ts、dist/index.mjs 或 index.js）',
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
    for (const staleExt of ['.ts', '.mts', '.js', '.mjs']) {
      await rm(join(dir, `${adapter.id}${staleExt}`), { force: true })
    }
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
  const folder = join(dir, cleanId)
  const targets = [
    join(dir, `${cleanId}.ts`),
    join(dir, `${cleanId}.mts`),
    join(dir, `${cleanId}.js`),
    join(dir, `${cleanId}.mjs`),
    folder,
  ]
  let removed = false
  for (const target of targets) {
    try {
      await rm(target, { recursive: true })
      removed = true
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error
    }
  }
  if (!removed) throw new Error(`未找到外部平台插件：${cleanId}`)
}
