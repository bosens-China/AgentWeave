import {
  assertAdapterApiVersion,
  CORE_PACKAGE_VERSION,
  extractAdapterConfig,
  isCoreVersionCompatible,
  loadTsModule,
  type UnifiedAdapter,
} from '@agentweave/core'
import type { ExternalAdapterConfig } from '@agentweave/protocol'
import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { object, optional, validFilePath } from '../files.js'
import { validateExternalAdapter } from './external-validation.js'

export const ADAPTER_MODULE_PATTERN = /\.(?:[cm]?[tj]s)$/iu
const DECLARATION_FILE_PATTERN = /\.d\.[cm]?ts$/iu

export function isAdapterModuleFile(filePath: string): boolean {
  return (
    ADAPTER_MODULE_PATTERN.test(filePath) &&
    !DECLARATION_FILE_PATTERN.test(filePath)
  )
}

const ADAPTER_ENTRY_CANDIDATES = [
  './adapter.ts',
  './index.ts',
  './dist/index.mjs',
  './dist/index.js',
  './index.mjs',
  './index.js',
  './src/adapter.ts',
  './src/index.ts',
  './adapter.mts',
  './index.mts',
]

export function hasAdapterHooks(candidate: Record<string, unknown>): boolean {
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

function packageExportEntry(pkg: Record<string, unknown>): string | undefined {
  const exp = pkg.exports
  if (
    typeof exp === 'string' &&
    exp.trim() &&
    isAdapterModuleFile(exp.trim())
  ) {
    return exp.trim()
  }
  if (object(exp)) {
    const root = exp['.']
    if (
      typeof root === 'string' &&
      root.trim() &&
      isAdapterModuleFile(root.trim())
    ) {
      return root.trim()
    }
    if (object(root)) {
      for (const key of ['import', 'node', 'default']) {
        const val = root[key]
        if (
          typeof val === 'string' &&
          val.trim() &&
          isAdapterModuleFile(val.trim())
        ) {
          return val.trim()
        }
      }
    }
  }
  if (
    typeof pkg.main === 'string' &&
    pkg.main.trim() &&
    isAdapterModuleFile(pkg.main.trim())
  ) {
    return pkg.main.trim()
  }
  return undefined
}

async function readPackageNpmMeta(folder: string): Promise<{
  npmPackage?: string
  npmVersion?: string
  entryCandidate?: string
  adapterApi?: number
  platformVersion?: string
  homepage?: string
  corePeerRange?: string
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
  const homepage =
    typeof pkg.homepage === 'string' && pkg.homepage.trim()
      ? pkg.homepage.trim()
      : undefined

  let adapterApi: number | undefined
  let platformVersion: string | undefined
  if (object(pkg.agentweave)) {
    const awMeta = pkg.agentweave
    if (awMeta.adapterApi !== undefined) {
      adapterApi = assertAdapterApiVersion({
        apiVersion: awMeta.adapterApi,
        npmPackage: npmPackage
          ? `${npmPackage}${npmVersion ? `@${npmVersion}` : ''}`
          : undefined,
        homepage,
        sourceLabel: folder,
      })
    }
    if (
      typeof awMeta.platformVersion === 'string' &&
      awMeta.platformVersion.trim()
    ) {
      platformVersion = awMeta.platformVersion.trim()
    }
  }

  let corePeerRange: string | undefined
  if (
    object(pkg.peerDependencies) &&
    typeof pkg.peerDependencies['@agentweave/core'] === 'string' &&
    pkg.peerDependencies['@agentweave/core'].trim()
  ) {
    corePeerRange = pkg.peerDependencies['@agentweave/core'].trim()
    if (!isCoreVersionCompatible(corePeerRange, CORE_PACKAGE_VERSION)) {
      const pkgLabel = npmPackage
        ? `${npmPackage}${npmVersion ? `@${npmVersion}` : ''}`
        : folder
      const homeHint = homepage ? `（参考：${homepage}）` : ''
      throw new Error(
        `社区适配器包 ${pkgLabel} 要求 @agentweave/core 版本满足 ${corePeerRange}，当前运行版本为 ${CORE_PACKAGE_VERSION}，请升级或更换兼容版本${homeHint}`,
      )
    }
  }

  return {
    npmPackage,
    npmVersion,
    entryCandidate,
    adapterApi,
    platformVersion,
    homepage,
    corePeerRange,
  }
}

export async function resolveDirectoryAdapterEntry(folder: string): Promise<{
  raw: ExternalAdapterConfig
  entry: string
  candidate: Record<string, unknown>
} | null> {
  const {
    npmPackage,
    npmVersion,
    entryCandidate,
    adapterApi,
    platformVersion,
    homepage,
  } = await readPackageNpmMeta(folder)
  const candidates = [
    ...(entryCandidate ? [entryCandidate] : []),
    ...ADAPTER_ENTRY_CANDIDATES,
  ]
  const tried = new Set<string>()
  for (const rawCandidate of candidates) {
    const normalized = rawCandidate.replace(/^\.\//u, '')
    if (tried.has(normalized) || !validFilePath(normalized)) continue
    tried.add(normalized)
    if (!isAdapterModuleFile(normalized)) continue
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
    if (
      adapterApi !== undefined &&
      extracted.apiVersion !== undefined &&
      adapterApi !== extracted.apiVersion
    ) {
      throw new Error(
        `插件 package.json 声明的 agentweave.adapterApi（v${adapterApi}）与代码导出的 apiVersion（v${extracted.apiVersion}）不一致`,
      )
    }
    const entry = `./${normalized}`
    const hooks = hasAdapterHooks(candidate)
    const raw = validateExternalAdapter({
      ...extracted,
      ...(adapterApi !== undefined &&
        extracted.apiVersion === undefined && { apiVersion: adapterApi }),
      ...(platformVersion && !extracted.platformVersion && { platformVersion }),
      ...(homepage && !extracted.homepage && { homepage }),
      ...(hooks && { entry }),
      ...(npmPackage && !extracted.npmPackage && { npmPackage }),
      ...(npmVersion && !extracted.npmVersion && { npmVersion }),
    })
    return { raw, entry, candidate }
  }
  return null
}
