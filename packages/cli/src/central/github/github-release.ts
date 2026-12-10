import {
  RELEASE_BUNDLE_FILE,
  RELEASE_BUNDLE_SUFFIX,
} from '@agentweave/protocol'
import { createHash } from 'node:crypto'
import type { Tree } from '../../adapters/types.js'
import { MAX_RELEASE_ARCHIVE_BYTES, readTarGzTree } from './tar-gz.js'

export { readTarGzTree } from './tar-gz.js'

const TIMEOUT_MS = 120_000
const MAX_PROBE_REDIRECTS = 5

type GitHubReleaseAsset = {
  id?: number
  name: string
  url?: string
  updated_at?: string
  browser_download_url: string
}

type GitHubReleasePayload = {
  tag_name?: string
  assets?: unknown
}

export type InspectedGithubRelease = {
  revision: string
  downloadUrl: string
  assetName: string
  tagName?: string
}

function releaseDownloadUrl(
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

function isAgentWeaveAsset(name: string): boolean {
  return name === RELEASE_BUNDLE_FILE || name.endsWith(RELEASE_BUNDLE_SUFFIX)
}

function extractTagFromLocation(location: string | null): string | undefined {
  if (!location) return undefined
  const match = /\/releases\/download\/([^/]+)\//u.exec(location)
  return match ? decodeURIComponent(match[1]) : undefined
}

function githubToken(): string | undefined {
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim()
  return token || undefined
}

async function readBoundedResponseBuffer(response: Response): Promise<Buffer> {
  const declared = Number.parseInt(
    response.headers.get('content-length') ?? '',
    10,
  )
  if (Number.isFinite(declared) && declared > MAX_RELEASE_ARCHIVE_BYTES) {
    throw new Error('Release 归档超过 256 MiB 安全上限')
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.length > MAX_RELEASE_ARCHIVE_BYTES) {
      throw new Error('Release 归档超过 256 MiB 安全上限')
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
      if (total > MAX_RELEASE_ARCHIVE_BYTES) {
        await reader.cancel()
        throw new Error('Release 归档超过 256 MiB 安全上限')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

function headerFingerprint(headers: Headers): string | undefined {
  const etag = headers.get('etag')?.replace(/[^a-zA-Z0-9._-]/gu, '')
  if (etag) return etag.slice(0, 16)
  const lastModified = headers.get('last-modified')?.trim()
  const contentLength = headers.get('content-length')?.trim()
  if (lastModified || contentLength) {
    return createHash('sha256')
      .update(`${lastModified ?? ''}|${contentLength ?? ''}`)
      .digest('hex')
      .slice(0, 12)
  }
  return undefined
}

function isGitHubApiUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' && parsed.hostname === 'api.github.com'
  } catch {
    return false
  }
}

async function probeDirectReleaseUrl(
  url: string,
  fetchImpl: typeof fetch,
  explicitRef?: string,
): Promise<{
  found: boolean
  status: number
  revision?: string
  tagName?: string
}> {
  let currentUrl = url
  let tagName = explicitRef
  let lastFingerprint: string | undefined

  for (let hop = 0; hop <= MAX_PROBE_REDIRECTS; hop += 1) {
    const res = await fetchImpl(currentUrl, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
      headers: { 'User-Agent': 'agentweave-cli' },
    })
    const fp = headerFingerprint(res.headers)
    if (fp) lastFingerprint = fp

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      const tagFromLoc = extractTagFromLocation(location)
      if (tagFromLoc) tagName = tagFromLoc
      if (!location || hop === MAX_PROBE_REDIRECTS) {
        const revision = `release:${tagName ?? 'latest'}${lastFingerprint ? `:${lastFingerprint}` : ''}`
        return { found: true, status: 200, revision, tagName }
      }
      currentUrl = new URL(location, currentUrl).href
      continue
    }

    if (res.ok) {
      const revision = `release:${tagName ?? 'latest'}${lastFingerprint ? `:${lastFingerprint}` : ''}`
      return { found: true, status: res.status, revision, tagName }
    }

    // Some presigned object-storage redirect targets reject HEAD (403/405) even though GET works.
    if (hop > 0 && (res.status === 403 || res.status === 405)) {
      const revision = `release:${tagName ?? 'latest'}${lastFingerprint ? `:${lastFingerprint}` : ''}`
      return { found: true, status: 200, revision, tagName }
    }

    return { found: false, status: res.status }
  }

  return { found: false, status: 404 }
}

export async function inspectGithubRelease(options: {
  owner: string
  repo: string
  ref?: string
  asset?: string
  explicit: boolean
  fetchImpl?: typeof fetch
}): Promise<InspectedGithubRelease | null> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const requestedAsset = options.asset?.trim()
  const assetName = requestedAsset || RELEASE_BUNDLE_FILE
  const directUrl = releaseDownloadUrl(
    options.owner,
    options.repo,
    assetName,
    options.ref,
  )

  let probe: Awaited<ReturnType<typeof probeDirectReleaseUrl>>
  try {
    probe = await probeDirectReleaseUrl(directUrl, fetchFn, options.ref?.trim())
  } catch (error) {
    if (!options.explicit) return null
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`检查 GitHub Release 失败（${directUrl}）：${detail}`, {
      cause: error,
    })
  }

  if (probe.found && probe.revision) {
    return {
      revision: probe.revision,
      downloadUrl: directUrl,
      assetName,
      tagName: probe.tagName,
    }
  }

  if (!options.explicit) return null

  const token = githubToken()

  if (requestedAsset && (!token || probe.status !== 404)) {
    throw new Error(
      `在 GitHub Release（${options.owner}/${options.repo}@${options.ref?.trim() || 'latest'}）中未找到指定资产「${requestedAsset}」（HTTP ${probe.status}）`,
    )
  }

  if (probe.status !== 404) {
    throw new Error(
      `检查 GitHub Release 失败（HTTP ${probe.status}）：${directUrl}`,
    )
  }

  const apiUrl = options.ref?.trim()
    ? `https://api.github.com/repos/${options.owner}/${options.repo}/releases/tags/${encodeURIComponent(options.ref.trim())}`
    : `https://api.github.com/repos/${options.owner}/${options.repo}/releases/latest`
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'agentweave-cli',
  }
  if (token) headers.Authorization = `Bearer ${token}`

  const res = await fetchFn(apiUrl, {
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000),
    headers,
  })
  if (res.status === 404) {
    const label = options.ref?.trim()
      ? `标签「${options.ref.trim()}」`
      : '最新正式版（latest）'
    throw new Error(
      `未在 GitHub 仓库 ${options.owner}/${options.repo} 找到 ${label} 对应的 Release`,
    )
  }
  if (res.status === 403 || res.status === 429) {
    throw new Error(
      `GitHub API 限流（HTTP ${res.status}）。请配置 GITHUB_TOKEN 环境变量，或在高级选项中直接填写资产文件名（如 ${RELEASE_BUNDLE_FILE}）`,
    )
  }
  if (!res.ok) {
    throw new Error(`查询 GitHub Releases API 失败（HTTP ${res.status}）`)
  }

  const payload = (await res.json()) as GitHubReleasePayload
  const rawAssets = Array.isArray(payload.assets) ? payload.assets : []
  const assets: GitHubReleaseAsset[] = []
  for (const item of rawAssets) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as Record<string, unknown>).name === 'string' &&
      typeof (item as Record<string, unknown>).browser_download_url === 'string'
    ) {
      const record = item as Record<string, unknown>
      assets.push({
        ...(typeof record.id === 'number' && { id: record.id }),
        name: record.name as string,
        ...(typeof record.url === 'string' && { url: record.url }),
        ...(typeof record.updated_at === 'string' && {
          updated_at: record.updated_at,
        }),
        browser_download_url: record.browser_download_url as string,
      })
    }
  }
  const tagName =
    typeof payload.tag_name === 'string'
      ? payload.tag_name
      : options.ref?.trim() || 'latest'

  let chosen: GitHubReleaseAsset
  if (requestedAsset) {
    const exact = assets.find((item) => item.name === requestedAsset)
    if (!exact) {
      throw new Error(
        `在 GitHub Release（${options.owner}/${options.repo}@${tagName}）中未找到指定资产「${requestedAsset}」`,
      )
    }
    chosen = exact
  } else {
    const matched = assets.filter((item) => isAgentWeaveAsset(item.name))
    if (!matched.length) {
      throw new Error(
        `GitHub Release（${options.owner}/${options.repo}@${tagName}）下未找到符合协议的 AgentWeave 产物包（期望 ${RELEASE_BUNDLE_FILE} 或 *${RELEASE_BUNDLE_SUFFIX}）`,
      )
    }
    if (matched.length > 1) {
      const names = matched.map((a) => a.name).join('、')
      throw new Error(
        `GitHub Release（${options.owner}/${options.repo}@${tagName}）包含多个产物包（${names}），请在高级选项中填写具体的资产文件名`,
      )
    }
    chosen = matched[0]
  }

  const stamp = chosen.updated_at || (chosen.id ? String(chosen.id) : '')
  return {
    revision: `release:${tagName}${stamp ? `:${stamp}` : ''}`,
    downloadUrl: token && chosen.url ? chosen.url : chosen.browser_download_url,
    assetName: chosen.name,
    tagName,
  }
}

export async function downloadGithubReleaseTree(
  downloadUrl: string,
  { fetchImpl }: { fetchImpl?: typeof fetch } = {},
): Promise<{ files: Tree['files']; modes: Record<string, number> }> {
  const fetchFn = fetchImpl ?? globalThis.fetch
  const headers: Record<string, string> = { 'User-Agent': 'agentweave-cli' }
  const token = githubToken()
  if (token && isGitHubApiUrl(downloadUrl)) {
    headers.Authorization = `Bearer ${token}`
    headers.Accept = 'application/octet-stream'
  }
  const response = await fetchFn(downloadUrl, {
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers,
  })
  if (!response.ok) {
    throw new Error(
      `下载 GitHub Release 归档失败（HTTP ${response.status}）：${downloadUrl}`,
    )
  }
  const buf = await readBoundedResponseBuffer(response)
  return readTarGzTree(buf)
}
