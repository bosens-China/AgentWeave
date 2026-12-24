import {
  RELEASE_BUNDLE_FILE,
  RELEASE_BUNDLE_SUFFIX,
  type OperationProgressReporter,
} from '@agentweave/protocol'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractTarGzBuffer, isInstallerExtractablePath } from './archive.js'
import type { ResolvedSourceRoot } from './source.js'

const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024

export type GitHubReleaseAsset = {
  name: string
  url?: string
  browser_download_url: string
}

type GitHubReleasePayload = {
  tag_name?: string
  assets?: unknown
}

export function getGitHubAuthToken(): string | undefined {
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim()
  return token || undefined
}

export function isAgentWeaveReleaseAsset(name: string): boolean {
  return name === RELEASE_BUNDLE_FILE || name.endsWith(RELEASE_BUNDLE_SUFFIX)
}

export const DEFAULT_TRANSIENT_RETRY_DELAYS_MS = [350, 800] as const

export function isTransientHttpStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599)
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Runs a single HTTP fetch with lightweight retries for transient network
 * failures and 5xx / 429 responses. Definitive 4xx statuses (including 404)
 * are returned immediately without retrying.
 */
export async function fetchWithTransientRetry(options: {
  url: string
  init: RequestInit
  timeoutMs: number
  fetchImpl: typeof fetch
  retryDelaysMs?: readonly number[]
  onRetry?: (attempt: number, reason: string) => void
}): Promise<Response> {
  const delays = options.retryDelaysMs ?? DEFAULT_TRANSIENT_RETRY_DELAYS_MS
  let lastError: unknown

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      const response = await options.fetchImpl(options.url, {
        ...options.init,
        signal: AbortSignal.timeout(options.timeoutMs),
      })
      if (isTransientHttpStatus(response.status) && attempt < delays.length) {
        const reason = `HTTP ${response.status}`
        await response.body?.cancel().catch(() => {})
        options.onRetry?.(attempt + 1, reason)
        await sleepMs(delays[attempt])
        continue
      }
      return response
    } catch (error) {
      lastError = error
      const isTimeout = error instanceof Error && error.name === 'TimeoutError'
      if (!isTimeout && attempt < delays.length) {
        const detail = error instanceof Error ? error.message : String(error)
        options.onRetry?.(attempt + 1, detail)
        await sleepMs(delays[attempt])
        continue
      }
      throw lastError
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

export async function readResponseBuffer(
  response: Response,
  url: string,
  onProgress?: OperationProgressReporter,
  message = '正在下载归档',
): Promise<{ buffer: Buffer; bytesTotal?: number }> {
  const contentLength = response.headers.get('content-length')
  let bytesTotal: number | undefined
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10)
    if (Number.isFinite(declared) && declared > 0) {
      if (declared > MAX_DOWNLOAD_BYTES) {
        await response.body?.cancel().catch(() => {})
        throw new Error(`远程归档体积超出安全上限（256 MiB）：${url}`)
      }
      bytesTotal = declared
    }
  }
  if (!response.body) {
    const arrayBuffer = await response.arrayBuffer()
    if (arrayBuffer.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(`远程归档体积超出安全上限（256 MiB）：${url}`)
    }
    const buffer = Buffer.from(arrayBuffer)
    onProgress?.({
      phase: 'acquire',
      status: 'update',
      message,
      bytesLoaded: buffer.byteLength,
      bytesTotal: bytesTotal ?? buffer.byteLength,
    })
    return { buffer, bytesTotal: bytesTotal ?? buffer.byteLength }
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
      onProgress?.({
        phase: 'acquire',
        status: 'update',
        message,
        bytesLoaded: total,
        ...(bytesTotal !== undefined && { bytesTotal }),
      })
    }
  } finally {
    reader.releaseLock()
  }
  return { buffer: Buffer.concat(chunks), bytesTotal }
}

export async function extractBufferToTempDir(
  gzBuffer: Buffer,
  displaySource: string,
  sourceKind: 'archive' | 'release',
  onProgress?: OperationProgressReporter,
): Promise<ResolvedSourceRoot> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'agentweave-install-'))
  const extractDir = join(tempRoot, 'bundle')
  const cleanup = async () => {
    await rm(tempRoot, { recursive: true, force: true })
  }
  const startedAt = Date.now()
  onProgress?.({
    phase: 'acquire',
    status: 'start',
    message: '正在解压构建产物',
  })
  try {
    await extractTarGzBuffer(gzBuffer, extractDir, {
      pathFilter: isInstallerExtractablePath,
    })
    onProgress?.({
      phase: 'acquire',
      status: 'success',
      message: '已解压构建产物',
      durationMs: Date.now() - startedAt,
    })
  } catch (error) {
    onProgress?.({
      phase: 'acquire',
      status: 'error',
      message: '解压构建产物失败',
      durationMs: Date.now() - startedAt,
    })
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

export async function fetchReleaseAssetsFromApi(options: {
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
    await response.body?.cancel().catch(() => {})
    const refHint = ref?.trim()
      ? `标签「${ref.trim()}」`
      : '最新正式版（latest）'
    throw new Error(
      `未在 GitHub 仓库 ${owner}/${repo} 中找到 ${refHint} 对应的 Release`,
    )
  }

  if (response.status === 403 || response.status === 429) {
    await response.body?.cancel().catch(() => {})
    throw new Error(
      `GitHub API 请求受限（HTTP ${response.status}）。请设置环境变量 GITHUB_TOKEN，或直接使用标准文件名「${RELEASE_BUNDLE_FILE}」/ 完整压缩包 URL 安装`,
    )
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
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

export async function selectReleaseAsset(options: {
  assets: GitHubReleaseAsset[]
  releaseLabel: string
  requestedAsset?: string
  ref?: string
  interactive?: boolean
  prompt?: (question: string) => Promise<string>
  log?: (line: string) => void
}): Promise<GitHubReleaseAsset> {
  const { assets, releaseLabel, requestedAsset, ref, interactive, prompt } =
    options
  if (requestedAsset) {
    const exact = assets.find((item) => item.name === requestedAsset)
    if (!exact) {
      throw new Error(
        `在 GitHub Release（${releaseLabel}）中未找到指定资产「${requestedAsset}」`,
      )
    }
    return exact
  }
  const matched = assets.filter((item) => isAgentWeaveReleaseAsset(item.name))
  if (!matched.length) {
    const refHint = ref?.trim()
      ? ''
      : '；若仓库最新 Release 非插件包，请使用 --release --ref <tag> 指定版本'
    throw new Error(
      `GitHub Release（${releaseLabel}）下未找到符合协议的 AgentWeave 产物包（期望文件名：${RELEASE_BUNDLE_FILE} 或 *${RELEASE_BUNDLE_SUFFIX}）${refHint}`,
    )
  }
  if (matched.length === 1) return matched[0]
  if (interactive && prompt) {
    const log = options.log ?? ((line: string) => console.log(line))
    log(`发现多个 AgentWeave Release 产物包（${releaseLabel}）：`)
    matched.forEach((item, index) => {
      log(`  ${index + 1}. ${item.name}`)
    })
    const answer = (
      await prompt('输入要安装的资产序号或文件名（回车取消）：')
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
    return byIndex ?? byName!
  }
  const names = matched.map((item) => item.name).join('、')
  throw new Error(
    `GitHub Release（${releaseLabel}）包含多个 AgentWeave 产物包（${names}），请使用 --asset <文件名> 明确指定`,
  )
}
