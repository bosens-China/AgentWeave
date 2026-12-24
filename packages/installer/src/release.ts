import {
  RELEASE_BUNDLE_FILE,
  type OperationProgressReporter,
} from '@agentweave/protocol'
import {
  extractBufferToTempDir,
  fetchReleaseAssetsFromApi,
  fetchWithTransientRetry,
  getGitHubAuthToken,
  isAgentWeaveReleaseAsset,
  readResponseBuffer,
  selectReleaseAsset,
  type GitHubReleaseAsset,
} from './release-api.js'
import type { ResolvedSourceRoot } from './source.js'

export { isAgentWeaveReleaseAsset }

const ARCHIVE_PATH_PATTERN = /\.(?:tar\.gz|tgz)$/iu
const ARCHIVE_URL_PATTERN = /^https?:\/\/.+\.(?:tar\.gz|tgz)(?:[?#].*)?$/iu
const GITHUB_SHORTHAND = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u
const GITHUB_HTTPS_URL =
  /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/iu

const DOWNLOAD_TIMEOUT_MS = 120_000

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

export async function acquireArchiveUrlSource(options: {
  url: string
  headers?: Record<string, string>
  fetchImpl?: typeof fetch
  retryDelaysMs?: readonly number[]
  onProgress?: OperationProgressReporter
}): Promise<ResolvedSourceRoot> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const startedAt = Date.now()
  const message = '正在下载远程归档'
  options.onProgress?.({ phase: 'acquire', status: 'start', message })
  let response: Response
  try {
    response = await fetchWithTransientRetry({
      url: options.url,
      init: {
        redirect: 'follow',
        headers: { 'User-Agent': 'agentweave-install', ...options.headers },
      },
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      fetchImpl: fetchFn,
      retryDelaysMs: options.retryDelaysMs,
      onRetry: (attempt) => {
        options.onProgress?.({
          phase: 'acquire',
          status: 'update',
          message: `${message}（第 ${attempt} 次重试）`,
        })
      },
    })
  } catch (error) {
    options.onProgress?.({
      phase: 'acquire',
      status: 'error',
      message: '下载远程归档失败',
      durationMs: Date.now() - startedAt,
    })
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`下载远程归档失败（${options.url}）：${detail}`, {
      cause: error,
    })
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    options.onProgress?.({
      phase: 'acquire',
      status: 'error',
      message: `下载远程归档失败（HTTP ${response.status}）`,
      durationMs: Date.now() - startedAt,
    })
    throw new Error(
      `下载远程归档失败（HTTP ${response.status}）：${options.url}`,
    )
  }

  let downloaded: { buffer: Buffer; bytesTotal?: number }
  try {
    downloaded = await readResponseBuffer(
      response,
      options.url,
      options.onProgress,
      message,
    )
  } catch (error) {
    options.onProgress?.({
      phase: 'acquire',
      status: 'error',
      message: '下载远程归档失败',
      durationMs: Date.now() - startedAt,
    })
    throw error
  }

  options.onProgress?.({
    phase: 'acquire',
    status: 'success',
    message: '已下载远程归档',
    bytesLoaded: downloaded.buffer.byteLength,
    ...(downloaded.bytesTotal !== undefined && {
      bytesTotal: downloaded.bytesTotal,
    }),
    durationMs: Date.now() - startedAt,
  })
  return extractBufferToTempDir(
    downloaded.buffer,
    options.url,
    'archive',
    options.onProgress,
  )
}

export type AutoProbeMiss = {
  kind: 'not-found' | 'error'
  detail: string
  url: string
}

export async function acquireGitHubReleaseSource(options: {
  owner: string
  repo: string
  ref?: string
  asset?: string
  explicit: boolean
  skipDirectProbe?: boolean
  interactive?: boolean
  prompt?: (question: string) => Promise<string>
  log?: (line: string) => void
  fetchImpl?: typeof fetch
  retryDelaysMs?: readonly number[]
  onAutoProbeMissed?: (miss: AutoProbeMiss) => void
  onProgress?: OperationProgressReporter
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
  const downloadLabel = `正在下载 Release 资产 ${directAssetName}`
  const startedAt = Date.now()
  const token = getGitHubAuthToken()

  if (!options.skipDirectProbe) {
    if (options.explicit) {
      options.onProgress?.({
        phase: 'acquire',
        status: 'start',
        message: downloadLabel,
      })
    }

    // Step 1: Try GitHub's zero-API-quota direct download URL first (with transient retry).
    let directResponse: Response
    try {
      directResponse = await fetchWithTransientRetry({
        url: directUrl,
        init: {
          redirect: 'follow',
          headers: { 'User-Agent': 'agentweave-install' },
        },
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        fetchImpl: fetchFn,
        retryDelaysMs: options.retryDelaysMs,
        onRetry: options.explicit
          ? (attempt) => {
              options.onProgress?.({
                phase: 'acquire',
                status: 'update',
                message: `${downloadLabel}（第 ${attempt} 次重试）`,
              })
            }
          : undefined,
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      if (!options.explicit) {
        options.onAutoProbeMissed?.({ kind: 'error', detail, url: directUrl })
        return null
      }
      options.onProgress?.({
        phase: 'acquire',
        status: 'error',
        message: `下载 Release 资产失败（${directAssetName}）`,
        durationMs: Date.now() - startedAt,
      })
      throw new Error(
        `下载 GitHub Release 归档失败（${directUrl}）：${detail}`,
        {
          cause: error,
        },
      )
    }

    if (directResponse.ok) {
      if (!options.explicit) {
        options.onProgress?.({
          phase: 'acquire',
          status: 'start',
          message: downloadLabel,
        })
      }
      let downloaded: { buffer: Buffer; bytesTotal?: number }
      try {
        downloaded = await readResponseBuffer(
          directResponse,
          directUrl,
          options.onProgress,
          downloadLabel,
        )
      } catch (error) {
        options.onProgress?.({
          phase: 'acquire',
          status: 'error',
          message: `下载 Release 资产失败（${directAssetName}）`,
          durationMs: Date.now() - startedAt,
        })
        throw error
      }
      options.onProgress?.({
        phase: 'acquire',
        status: 'success',
        message: `已下载 Release 资产 ${directAssetName}`,
        bytesLoaded: downloaded.buffer.byteLength,
        ...(downloaded.bytesTotal !== undefined && {
          bytesTotal: downloaded.bytesTotal,
        }),
        durationMs: Date.now() - startedAt,
      })
      return extractBufferToTempDir(
        downloaded.buffer,
        directUrl,
        'release',
        options.onProgress,
      )
    }

    await directResponse.body?.cancel().catch(() => {})

    if (!options.explicit) {
      options.onAutoProbeMissed?.({
        kind: directResponse.status === 404 ? 'not-found' : 'error',
        detail: `HTTP ${directResponse.status}`,
        url: directUrl,
      })
      return null
    }

    if (requestedAsset && (!token || directResponse.status !== 404)) {
      options.onProgress?.({
        phase: 'acquire',
        status: 'error',
        message: `未找到指定 Release 资产 ${requestedAsset}`,
        durationMs: Date.now() - startedAt,
      })
      const refLabel = options.ref?.trim() || 'latest'
      throw new Error(
        `在 GitHub Release（${options.owner}/${options.repo} @ ${refLabel}）中未找到指定资产「${requestedAsset}」（HTTP ${directResponse.status}）`,
      )
    }

    if (directResponse.status !== 404) {
      options.onProgress?.({
        phase: 'acquire',
        status: 'error',
        message: `下载 Release 归档失败（HTTP ${directResponse.status}）`,
        durationMs: Date.now() - startedAt,
      })
      throw new Error(
        `下载 GitHub Release 归档失败（HTTP ${directResponse.status}）：${directUrl}`,
      )
    }
  }

  // Step 2: Explicit --release missed default filename (or private repo with token); inspect release assets via API.
  const apiStartedAt = Date.now()
  options.onProgress?.({
    phase: 'acquire',
    status: 'update',
    message: `正在查询 GitHub Releases API（${options.owner}/${options.repo}）`,
  })
  let tagName: string | undefined
  let assets: GitHubReleaseAsset[]
  try {
    ;({ tagName, assets } = await fetchReleaseAssetsFromApi({
      owner: options.owner,
      repo: options.repo,
      ref: options.ref,
      fetchImpl: fetchFn,
    }))
    options.onProgress?.({
      phase: 'acquire',
      status: 'success',
      message: `已获取 Release 资产列表（${assets.length} 项）`,
      durationMs: Date.now() - apiStartedAt,
    })
  } catch (error) {
    options.onProgress?.({
      phase: 'acquire',
      status: 'error',
      message: '查询 GitHub Releases API 失败',
      durationMs: Date.now() - apiStartedAt,
    })
    throw error
  }

  const releaseLabel = `${options.owner}/${options.repo}@${tagName ?? options.ref?.trim() ?? 'latest'}`
  const chosen = await selectReleaseAsset({
    assets,
    releaseLabel,
    requestedAsset,
    ref: options.ref,
    interactive: options.interactive,
    prompt: options.prompt,
    log: options.log,
  })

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
    retryDelaysMs: options.retryDelaysMs,
    onProgress: options.onProgress,
  })
  return { ...assetSource, sourceKind: 'release' }
}
