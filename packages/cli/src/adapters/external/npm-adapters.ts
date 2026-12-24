import type {
  ExternalAdapterConfig,
  NpmAdapterSearchItem,
  NpmAdapterSearchResult,
  NpmAdapterSort,
  NpmAdapterSource,
} from '@agentweave/protocol'
import { createHash, timingSafeEqual } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readTarGzTree } from '../../central/github/tar-gz.js'
import { writeTree } from '../files.js'
import {
  installExternalAdapter,
  readExternalAdapters,
  resolveDirectoryAdapterEntry,
} from './external.js'

export const NPM_OFFICIAL_ORG = '@agentweave'
export const NPM_OFFICIAL_ADAPTER_PREFIX = '@agentweave/adapter-'
export const NPM_ADAPTER_PREFIX = 'agentweave-adapter-'

const OFFICIAL_ADAPTER_PATTERN =
  /^@agentweave\/(?:adapter-|agentweave-adapter-)[a-z0-9][a-z0-9._-]{0,63}$/
const COMMUNITY_ADAPTER_PATTERN =
  /^agentweave-adapter-[a-z0-9][a-z0-9._-]{0,63}$/
const DEFAULT_REGISTRY = 'https://registry.npmjs.org'
const MAX_TARBALL_BYTES = 16 * 1024 * 1024
const MAX_EXTRACTED_TARBALL_BYTES = 64 * 1024 * 1024
const MAX_EXTRACTED_TARBALL_FILES = 2000
const SEARCH_TIMEOUT_MS = 20_000
const META_TIMEOUT_MS = 20_000
const TARBALL_TIMEOUT_MS = 60_000

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]'
}

function assertSafeTarballUrl(tarballUrl: string, registryBase: string): void {
  let parsed: URL
  try {
    parsed = new URL(tarballUrl)
  } catch {
    throw new Error(`npm 发布包地址无效：${tarballUrl}`)
  }
  if (parsed.protocol === 'https:') return
  let registryParsed: URL | undefined
  try {
    registryParsed = new URL(registryBase)
  } catch {
    // Invalid registry base URL: disallow plain HTTP tarball fallback.
  }
  if (
    parsed.protocol === 'http:' &&
    isLoopbackHost(parsed.hostname) &&
    registryParsed?.protocol === 'http:' &&
    isLoopbackHost(registryParsed.hostname)
  ) {
    return
  }
  throw new Error(`npm 发布包必须使用 HTTPS 协议：${tarballUrl}`)
}

async function readBoundedTarball(
  response: Response,
  packageName: string,
): Promise<Buffer> {
  const declared = Number.parseInt(
    response.headers.get('content-length') ?? '',
    10,
  )
  if (Number.isFinite(declared) && declared > MAX_TARBALL_BYTES) {
    throw new Error(`适配器包 ${packageName} 体积超过 16MB 限制`)
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.byteLength > MAX_TARBALL_BYTES) {
      throw new Error(`适配器包 ${packageName} 体积超过 16MB 限制`)
    }
    return buf
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_TARBALL_BYTES) {
        await reader.cancel()
        throw new Error(`适配器包 ${packageName} 体积超过 16MB 限制`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

function verifyTarballIntegrity(
  tarballBuffer: Buffer,
  dist: { integrity?: string; shasum?: string } | undefined,
  label: string,
): void {
  const integrity = dist?.integrity?.trim()
  if (integrity) {
    const tokens = integrity.split(/\s+/u).filter(Boolean)
    let checked = false
    for (const token of tokens) {
      const match = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+=*)$/u.exec(token)
      if (!match) continue
      checked = true
      const [, algo, expectedBase64] = match
      const actual = createHash(algo).update(tarballBuffer).digest()
      const expected = Buffer.from(expectedBase64, 'base64')
      if (
        actual.length === expected.length &&
        timingSafeEqual(actual, expected)
      ) {
        return
      }
    }
    throw new Error(
      checked
        ? `适配器包 ${label} 完整性校验失败（integrity 不匹配）`
        : `适配器包 ${label} 包含不支持的 integrity 格式：${integrity}`,
    )
  }
  const shasum = dist?.shasum?.trim().toLowerCase()
  if (shasum) {
    if (!/^[0-9a-f]{40}$/u.test(shasum)) {
      throw new Error(`适配器包 ${label} 包含无效的 shasum：${shasum}`)
    }
    const actual = createHash('sha1').update(tarballBuffer).digest()
    const expected = Buffer.from(shasum, 'hex')
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      throw new Error(`适配器包 ${label} 校验和校验失败（shasum 不匹配）`)
    }
  }
}

export function classifyNpmAdapterPackage(
  name: string,
): NpmAdapterSource | null {
  const trimmed = name.trim()
  if (OFFICIAL_ADAPTER_PATTERN.test(trimmed)) return 'official'
  if (COMMUNITY_ADAPTER_PATTERN.test(trimmed)) return 'community'
  return null
}

export function isValidNpmAdapterPackageName(name: string): boolean {
  return classifyNpmAdapterPackage(name) !== null
}

function adapterSuffix(name: string): string {
  return name.replace(
    /^(?:@agentweave\/(?:adapter-|agentweave-adapter-)|agentweave-adapter-)/u,
    '',
  )
}

type SearchApiObject = {
  package?: {
    name?: string
    version?: string
    description?: string
    date?: string
    author?: { name?: string }
    publisher?: { username?: string }
    links?: { npm?: string; homepage?: string }
  }
  downloads?: {
    weekly?: number
    monthly?: number
  }
  score?: {
    final?: number
    detail?: {
      popularity?: number
      quality?: number
      maintenance?: number
    }
  }
}

type SearchApiResponse = {
  objects?: SearchApiObject[]
  total?: number
}

function sortWeights(sort: NpmAdapterSort): string {
  if (sort === 'downloads') {
    return '&popularity=1.0&quality=0.0&maintenance=0.0'
  }
  if (sort === 'updated') {
    return '&maintenance=1.0&popularity=0.0&quality=0.0'
  }
  return ''
}

function sortItems(
  items: NpmAdapterSearchItem[],
  sort: NpmAdapterSort,
): NpmAdapterSearchItem[] {
  if (sort === 'relevance') return items
  return [...items].sort((left, right) => {
    if (sort === 'updated') {
      const rightTime = Date.parse(right.date ?? '') || 0
      const leftTime = Date.parse(left.date ?? '') || 0
      if (rightTime !== leftTime) return rightTime - leftTime
      return left.name.localeCompare(right.name)
    }
    const rightDownloads = right.downloadsWeekly ?? right.downloadsMonthly ?? -1
    const leftDownloads = left.downloadsWeekly ?? left.downloadsMonthly ?? -1
    if (rightDownloads !== leftDownloads) {
      return rightDownloads - leftDownloads
    }
    const rightPop = right.popularity ?? -1
    const leftPop = left.popularity ?? -1
    if (rightPop !== leftPop) return rightPop - leftPop
    if (left.source !== right.source) {
      return left.source === 'official' ? -1 : 1
    }
    return left.name.localeCompare(right.name)
  })
}

export async function searchNpmAdapters({
  query = '',
  source = 'all',
  sort = 'downloads',
  from = 0,
  size = 20,
  repositoryRoot,
  registryUrl = DEFAULT_REGISTRY,
  fetchImpl = fetch,
}: {
  query?: string
  source?: 'all' | NpmAdapterSource
  sort?: NpmAdapterSort
  from?: number
  size?: number
  repositoryRoot?: string
  registryUrl?: string
  fetchImpl?: typeof fetch
} = {}): Promise<NpmAdapterSearchResult> {
  const cleaned = query.trim()
  const safeFrom = Number.isFinite(from) && from > 0 ? Math.floor(from) : 0
  const safeSize =
    Number.isFinite(size) && size > 0
      ? Math.min(50, Math.max(1, Math.floor(size)))
      : 20
  const base = registryUrl.replace(/\/+$/u, '')
  const weights = sortWeights(sort)

  const queries: Array<{ expected: NpmAdapterSource; text: string }> = []
  if (source === 'all' || source === 'official') {
    queries.push({
      expected: 'official',
      text: cleaned ? `scope:agentweave ${cleaned}` : 'scope:agentweave',
    })
  }
  if (source === 'all' || source === 'community') {
    const communityText = cleaned
      ? cleaned.includes(NPM_ADAPTER_PREFIX)
        ? cleaned
        : `${NPM_ADAPTER_PREFIX} ${cleaned}`
      : NPM_ADAPTER_PREFIX
    queries.push({
      expected: 'community',
      text: communityText,
    })
  }

  const responses = await Promise.all(
    queries.map(async ({ expected, text }) => {
      const url = `${base}/-/v1/search?text=${encodeURIComponent(text)}&size=${safeSize}&from=${safeFrom}${weights}`
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      })
      if (!response.ok) {
        throw new Error(`npm 搜索失败（HTTP ${response.status}）`)
      }
      const data = (await response.json()) as SearchApiResponse
      const objects = data.objects ?? []
      const total = typeof data.total === 'number' ? data.total : objects.length
      return { expected, objects, total }
    }),
  )

  const installed = await readExternalAdapters(repositoryRoot)
  const installedByPkg = new Map<string, ExternalAdapterConfig>()
  const installedById = new Map<string, ExternalAdapterConfig>()
  for (const item of installed) {
    if (item.npmPackage) installedByPkg.set(item.npmPackage, item)
    installedById.set(item.id, item)
  }

  const seen = new Set<string>()
  const items: NpmAdapterSearchItem[] = []
  let hasMore = false
  let rawTotal = 0

  for (const { expected, objects, total } of responses) {
    rawTotal += total
    if (objects.length > 0 && safeFrom + objects.length < total) {
      hasMore = true
    }
    for (const entry of objects) {
      const pkg = entry.package
      if (!pkg?.name || !pkg.version) continue
      if (seen.has(pkg.name)) continue
      const pkgSource = classifyNpmAdapterPackage(pkg.name)
      if (!pkgSource || pkgSource !== expected) continue
      seen.add(pkg.name)
      const suffix = adapterSuffix(pkg.name)
      const matched = installedByPkg.get(pkg.name) ?? installedById.get(suffix)
      items.push({
        name: pkg.name,
        version: pkg.version,
        source: pkgSource,
        ...(pkg.description && { description: pkg.description }),
        ...(pkg.author?.name || pkg.publisher?.username
          ? { author: pkg.author?.name ?? pkg.publisher?.username }
          : {}),
        ...(pkg.date && { date: pkg.date }),
        ...(pkg.links?.homepage && { homepage: pkg.links.homepage }),
        npmUrl:
          pkg.links?.npm ??
          `https://www.npmjs.com/package/${encodeURIComponent(pkg.name)}`,
        ...(typeof entry.downloads?.weekly === 'number' && {
          downloadsWeekly: entry.downloads.weekly,
        }),
        ...(typeof entry.downloads?.monthly === 'number' && {
          downloadsMonthly: entry.downloads.monthly,
        }),
        ...(typeof entry.score?.detail?.popularity === 'number' && {
          popularity: entry.score.detail.popularity,
        }),
        ...(matched && { installed: true, installedId: matched.id }),
      })
    }
  }

  const sorted = sortItems(items, sort)
  return {
    items: sorted,
    total: !hasMore && safeFrom === 0 ? sorted.length : rawTotal,
    hasMore,
    nextFrom: safeFrom + safeSize,
  }
}

type RegistryLatestResponse = {
  name?: string
  version?: string
  dist?: {
    tarball?: string
    integrity?: string
    shasum?: string
  }
}

export async function installNpmAdapter(
  repositoryRoot: string,
  rawPackageName: string,
  {
    registryUrl = DEFAULT_REGISTRY,
    fetchImpl = fetch,
  }: {
    registryUrl?: string
    fetchImpl?: typeof fetch
  } = {},
): Promise<ExternalAdapterConfig> {
  const packageName = rawPackageName.trim()
  if (!isValidNpmAdapterPackageName(packageName)) {
    throw new Error(
      `仅允许安装官方 ${NPM_OFFICIAL_ADAPTER_PREFIX}* 或外部 ${NPM_ADAPTER_PREFIX}* 适配器包，收到：${packageName}`,
    )
  }
  const base = registryUrl.replace(/\/+$/u, '')
  const encoded = packageName.startsWith('@')
    ? `@${encodeURIComponent(packageName.slice(1))}`
    : encodeURIComponent(packageName)
  const metaUrl = `${base}/${encoded}/latest`
  const metaResp = await fetchImpl(metaUrl, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(META_TIMEOUT_MS),
  })
  if (!metaResp.ok) {
    throw new Error(
      `无法从 npm 获取适配器 ${packageName}（HTTP ${metaResp.status}）`,
    )
  }
  const meta = (await metaResp.json()) as RegistryLatestResponse
  const tarballUrl = meta.dist?.tarball
  const version = meta.version
  if (!tarballUrl || !version) {
    throw new Error(`npm 包 ${packageName} 缺少有效的发布包地址`)
  }
  assertSafeTarballUrl(tarballUrl, base)
  const tarballResp = await fetchImpl(tarballUrl, {
    signal: AbortSignal.timeout(TARBALL_TIMEOUT_MS),
  })
  if (!tarballResp.ok) {
    throw new Error(
      `下载适配器包 ${packageName}@${version} 失败（HTTP ${tarballResp.status}）`,
    )
  }
  const tarballBuffer = await readBoundedTarball(tarballResp, packageName)
  verifyTarballIntegrity(tarballBuffer, meta.dist, `${packageName}@${version}`)

  const extracted = await readTarGzTree(tarballBuffer, {
    maxBytes: MAX_EXTRACTED_TARBALL_BYTES,
    maxExpandedBytes: MAX_EXTRACTED_TARBALL_BYTES,
    maxFiles: MAX_EXTRACTED_TARBALL_FILES,
  })
  const packageFiles: Record<string, string> = Object.create(null)
  const packageModes: Record<string, number> = Object.create(null)
  for (const [rel, data] of Object.entries(extracted.files)) {
    if (!rel.startsWith('package/')) continue
    const stripped = rel.slice('package/'.length)
    if (!stripped) continue
    packageFiles[stripped] = data
    if (extracted.modes[rel]) packageModes[stripped] = extracted.modes[rel]
  }
  if (!Object.keys(packageFiles).length) {
    throw new Error(`npm 包 ${packageName} 归档缺少 package/ 目录内容`)
  }

  const staging = await mkdtemp(join(tmpdir(), 'agentweave-npm-adapter-'))
  try {
    const packageDir = join(staging, 'package')
    await writeTree(packageDir, packageFiles, packageModes)
    const resolved = await resolveDirectoryAdapterEntry(packageDir)
    if (!resolved) {
      throw new Error(
        `npm 包 ${packageName} 缺少有效的 TypeScript 插件入口（defineAdapter）`,
      )
    }
    const installed = await installExternalAdapter(repositoryRoot, packageDir)
    return {
      ...installed,
      npmPackage: installed.npmPackage ?? packageName,
      npmVersion: installed.npmVersion ?? version,
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
