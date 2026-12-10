import {
  RELEASE_BUNDLE_FILE,
  RELEASE_BUNDLE_SUFFIX,
} from '@agentweave/protocol'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractTarGzBuffer } from './archive.js'
import type { ResolvedSourceRoot } from './source.js'

const ARCHIVE_PATH_PATTERN = /\.(?:tar\.gz|tgz)$/iu
const ARCHIVE_URL_PATTERN = /^https?:\/\/.+\.(?:tar\.gz|tgz)(?:[?#].*)?$/iu
const GITHUB_SHORTHAND = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u
const GITHUB_HTTPS_URL =
  /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/iu

const DOWNLOAD_TIMEOUT_MS = 120_000
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024

type GitHubReleaseAsset = {
  name: string
  url?: string
  browser_download_url: string
}

type GitHubReleasePayload = {
  tag_name?: string
  assets?: unknown
}

export function isArchivePath(value: string): boolean {
  return ARCHIVE_PATH_PATTERN.test(value.trim())
}

export function isArchiveUrl(value: string): boolean {
  return ARCHIVE_URL_PATTERN.test(value.trim())
}

export function parseGitHubRepo(
  source: string,
): { owner: string; repo: string } | null {
  const trimmed = source.trim()
  if (trimmed.startsWith('.') || trimmed.startsWith('/')) return null
  const httpsMatch = GITHUB_HTTPS_URL.exec(trimmed)
  if (httpsMatch) {
    return { owner: httpsMatch[1], repo: httpsMatch[2] }
  }
  const shortMatch = GITHUB_SHORTHAND.exec(trimmed)
  if (shortMatch) {
    return { owner: shortMatch[1], repo: shortMatch[2] }
  }
  return null
}

export function isAgentWeaveReleaseAsset(name: string): boolean {
  return name === RELEASE_BUNDLE_FILE || name.endsWith(RELEASE_BUNDLE_SUFFIX)
}

export function buildGitHubReleaseDownloadUrl(
  owner: string,
  repo: string,
  assetName: string,
  ref?: string,
): string {
  const encodedAsset = encodeURIComponent(assetName)
  if (ref?.trim()) {
    return `https://github.com/${owner}/${repo}/releases/download/${encodeURIComponent(ref.trim())}/${encodedAsset}`
  }
  return `https://github.com/${owner}/${repo}/releases/latest/download/${encodedAsset}`
}

function getGitHubAuthToken(): string | undefined {
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim()
  return token || undefined
}

async function readResponseBuffer(
  response: Response,
  url: string,
): Promise<Buffer> {
  const contentLength = response.headers.get('content-length')
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10)
    if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
      throw new Error(`远程归档体积超出安全上限（256 MiB）：${url}`)
    }
  }
  if (!response.body) {
    const arrayBuffer = await response.arrayBuffer()
    if (arrayBuffer.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(`远程归档体积超出安全上限（256 MiB）：${url}`)
    }
    return Buffer.from(arrayBuffer)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_DOWNLOAD_BYTES) {
        await reader.cancel()
        throw new Error(`远程归档体积超出安全上限（256 MiB）：${url}`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

async function extractBufferToTempDir(
  gzBuffer: Buffer,
  displaySource: string,
  sourceKind: 'archive' | 'release',
): Promise<ResolvedSourceRoot> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'agentweave-install-'))
  const extractDir = join(tempRoot, 'bundle')
  const cleanup = async () => {
    await rm(tempRoot, { recursive: true, force: true })
  }
  try {
    await extractTarGzBuffer(gzBuffer, extractDir)
  } catch (error) {
    await cleanup()
    throw error
  }
  return {
    root: extractDir,
    remote: true,
    sourceKind,
    displaySource,
    cleanup,
  }
}

export async function acquireArchiveUrlSource(options: {
  url: string
  headers?: Record<string, string>
  fetchImpl?: typeof fetch
}): Promise<ResolvedSourceRoot> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  let response: Response
  try {
    response = await fetchFn(options.url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      headers: { 'User-Agent': 'agentweave-install', ...options.headers },
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`下载远程归档失败（${options.url}）：${detail}`, {
      cause: error,
    })
  }

  if (!response.ok) {
    throw new Error(
      `下载远程归档失败（HTTP ${response.status}）：${options.url}`,
    )
  }

  const buffer = await readResponseBuffer(response, options.url)
  return extractBufferToTempDir(buffer, options.url, 'archive')
}

async function fetchReleaseAssetsFromApi(options: {
  owner: string
  repo: string
  ref?: string
  fetchImpl: typeof fetch
}): Promise<{ tagName?: string; assets: GitHubReleaseAsset[] }> {
  const { owner, repo, ref, fetchImpl } = options
  const apiUrl = ref?.trim()
    ? `https://api.github.com/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(ref.trim())}`
    : `https://api.github.com/repos/${owner}/${repo}/releases/latest`

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'agentweave-install',
  }
  const token = getGitHubAuthToken()
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  let response: Response
  try {
    response = await fetchImpl(apiUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(30_000),
      headers,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`查询 GitHub Releases API 失败（${apiUrl}）：${detail}`, {
      cause: error,
    })
  }

  if (response.status === 404) {
    const refHint = ref?.trim()
      ? `标签「${ref.trim()}」`
      : '最新正式版（latest）'
    throw new Error(
      `未在 GitHub 仓库 ${owner}/${repo} 中找到 ${refHint} 对应的 Release`,
    )
  }

  if (response.status === 403 || response.status === 429) {
    throw new Error(
      `GitHub API 请求受限（HTTP ${response.status}）。请设置环境变量 GITHUB_TOKEN，或直接使用标准文件名「${RELEASE_BUNDLE_FILE}」/ 完整压缩包 URL 安装`,
    )
  }

  if (!response.ok) {
    throw new Error(
      `查询 GitHub Releases API 失败（HTTP ${response.status}）：${apiUrl}`,
    )
  }

  const payload = (await response.json()) as GitHubReleasePayload
  const rawAssets = Array.isArray(payload.assets) ? payload.assets : []
  const assets: GitHubReleaseAsset[] = []
  for (const item of rawAssets) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as Record<string, unknown>).name === 'string' &&
      typeof (item as Record<string, unknown>).browser_download_url === 'string'
    ) {
      const record = item as {
        name: string
        url?: unknown
        browser_download_url: string
      }
      assets.push({
        name: record.name,
        ...(typeof record.url === 'string' && { url: record.url }),
        browser_download_url: record.browser_download_url,
      })
    }
  }
  return {
    tagName:
      typeof payload.tag_name === 'string' ? payload.tag_name : undefined,
    assets,
  }
}

export async function acquireGitHubReleaseSource(options: {
  owner: string
  repo: string
  ref?: string
  asset?: string
  explicit: boolean
  interactive?: boolean
  prompt?: (question: string) => Promise<string>
  log?: (line: string) => void
  fetchImpl?: typeof fetch
}): Promise<ResolvedSourceRoot | null> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const requestedAsset = options.asset?.trim()
  const directAssetName = requestedAsset || RELEASE_BUNDLE_FILE
  const directUrl = buildGitHubReleaseDownloadUrl(
    options.owner,
    options.repo,
    directAssetName,
    options.ref,
  )

  // Step 1: Try GitHub's zero-API-quota direct download URL first.
  let directResponse: Response
  try {
    directResponse = await fetchFn(directUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      headers: { 'User-Agent': 'agentweave-install' },
    })
  } catch (error) {
    if (!options.explicit) {
      // Auto-probe falls back gracefully to git clone (e.g. git proxy / offline).
      return null
    }
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`下载 GitHub Release 归档失败（${directUrl}）：${detail}`, {
      cause: error,
    })
  }

  if (directResponse.ok) {
    const buffer = await readResponseBuffer(directResponse, directUrl)
    return extractBufferToTempDir(buffer, directUrl, 'release')
  }

  // Auto-probe only checks the standard zero-API-quota filename; fall back to git on miss.
  if (!options.explicit) {
    return null
  }

  const token = getGitHubAuthToken()

  if (requestedAsset && (!token || directResponse.status !== 404)) {
    const refLabel = options.ref?.trim() || 'latest'
    throw new Error(
      `在 GitHub Release（${options.owner}/${options.repo} @ ${refLabel}）中未找到指定资产「${requestedAsset}」（HTTP ${directResponse.status}）`,
    )
  }

  if (directResponse.status !== 404) {
    throw new Error(
      `下载 GitHub Release 归档失败（HTTP ${directResponse.status}）：${directUrl}`,
    )
  }

  // Step 2: Explicit --release missed default filename (or private repo with token); inspect release assets via API.
  const { tagName, assets } = await fetchReleaseAssetsFromApi({
    owner: options.owner,
    repo: options.repo,
    ref: options.ref,
    fetchImpl: fetchFn,
  })
  const releaseLabel = `${options.owner}/${options.repo}@${tagName ?? options.ref?.trim() ?? 'latest'}`

  let chosen: GitHubReleaseAsset
  if (requestedAsset) {
    const exact = assets.find((item) => item.name === requestedAsset)
    if (!exact) {
      throw new Error(
        `在 GitHub Release（${releaseLabel}）中未找到指定资产「${requestedAsset}」`,
      )
    }
    chosen = exact
  } else {
    const matched = assets.filter((item) => isAgentWeaveReleaseAsset(item.name))
    if (!matched.length) {
      const refHint = options.ref?.trim()
        ? ''
        : '；若仓库最新 Release 非插件包，请使用 --release --ref <tag> 指定版本'
      throw new Error(
        `GitHub Release（${releaseLabel}）下未找到符合协议的 AgentWeave 产物包（期望文件名：${RELEASE_BUNDLE_FILE} 或 *${RELEASE_BUNDLE_SUFFIX}）${refHint}`,
      )
    }

    chosen = matched[0]
    if (matched.length > 1) {
      if (options.interactive && options.prompt) {
        const log = options.log ?? ((line: string) => console.log(line))
        log(`发现多个 AgentWeave Release 产物包（${releaseLabel}）：`)
        matched.forEach((item, index) => {
          log(`  ${index + 1}. ${item.name}`)
        })
        const answer = (
          await options.prompt('输入要安装的资产序号或文件名（回车取消）：')
        ).trim()
        if (!answer) {
          throw new Error('已取消安装。')
        }
        const num = Number(answer)
        const byIndex =
          Number.isInteger(num) && num >= 1 && num <= matched.length
            ? matched[num - 1]
            : undefined
        const byName = matched.find((item) => item.name === answer)
        if (!byIndex && !byName) {
          throw new Error(`无效的 Release 资产选项：${answer}`)
        }
        chosen = byIndex ?? byName!
      } else {
        const names = matched.map((item) => item.name).join('、')
        throw new Error(
          `GitHub Release（${releaseLabel}）包含多个 AgentWeave 产物包（${names}），请使用 --asset <文件名> 明确指定`,
        )
      }
    }
  }

  const useApiAsset = Boolean(token && chosen.url)
  const assetSource = await acquireArchiveUrlSource({
    url: useApiAsset ? chosen.url! : chosen.browser_download_url,
    headers: useApiAsset
      ? {
          Authorization: `Bearer ${token}`,
          Accept: 'application/octet-stream',
        }
      : undefined,
    fetchImpl: fetchFn,
  })
  return {
    ...assetSource,
    sourceKind: 'release',
  }
}
