import {
  RELEASE_BUNDLE_FILE,
  RELEASE_BUNDLE_SUFFIX,
} from '@agentweave/protocol'
import type { Tree } from '../../adapters/types.js'
import { MAX_RELEASE_ARCHIVE_BYTES, readTarGzTree } from './tar-gz.js'

export { readTarGzTree } from './tar-gz.js'

const TIMEOUT_MS = 120_000

type GitHubReleaseAsset = {
  id?: number
  name: string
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
  const first = await fetchImpl(url, {
    method: 'HEAD',
    redirect: 'manual',
    signal: AbortSignal.timeout(20_000),
    headers: { 'User-Agent': 'agentweave-cli' },
  })
  if (first.status >= 300 && first.status < 400) {
    const location = first.headers.get('location')
    const tagFromLoc = extractTagFromLocation(location) ?? explicitRef
    const resolvedUrl = location ? new URL(location, url).href : url
    if (location && /\/releases\/download\//u.test(location)) {
      const second = await fetchImpl(resolvedUrl, {
        method: 'HEAD',
        redirect: 'manual',
        signal: AbortSignal.timeout(20_000),
        headers: { 'User-Agent': 'agentweave-cli' },
      })
      if (second.status === 404) return { found: false, status: 404 }
      if (second.status >= 200 && second.status < 400) {
        const etag = second.headers
          .get('etag')
          ?.replace(/[^a-zA-Z0-9._-]/gu, '')
        const revision = `release:${tagFromLoc ?? 'latest'}${etag ? `:${etag.slice(0, 12)}` : ''}`
        return { found: true, status: 200, revision, tagName: tagFromLoc }
      }
      return { found: false, status: second.status }
    }
    const etag = first.headers.get('etag')?.replace(/[^a-zA-Z0-9._-]/gu, '')
    const revision = `release:${tagFromLoc ?? 'latest'}${etag ? `:${etag.slice(0, 12)}` : ''}`
    return { found: true, status: 200, revision, tagName: tagFromLoc }
  }
  if (first.ok) {
    const etag = first.headers.get('etag')?.replace(/[^a-zA-Z0-9._-]/gu, '')
    const revision = `release:${explicitRef ?? 'latest'}${etag ? `:${etag.slice(0, 12)}` : ''}`
    return { found: true, status: first.status, revision, tagName: explicitRef }
  }
  return { found: false, status: first.status }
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

  if (requestedAsset) {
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
  const token = githubToken()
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
  const assets: GitHubReleaseAsset[] = rawAssets.filter(
    (item): item is GitHubReleaseAsset =>
      Boolean(
        item &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).name === 'string' &&
        typeof (item as Record<string, unknown>).browser_download_url ===
          'string',
      ),
  )
  const matched = assets.filter((item) => isAgentWeaveAsset(item.name))
  const tagName =
    typeof payload.tag_name === 'string'
      ? payload.tag_name
      : options.ref?.trim() || 'latest'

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

  const chosen = matched[0]
  const stamp = chosen.updated_at || (chosen.id ? String(chosen.id) : '')
  return {
    revision: `release:${tagName}${stamp ? `:${stamp}` : ''}`,
    downloadUrl: chosen.browser_download_url,
    assetName: chosen.name,
    tagName,
  }
}

export async function downloadGithubReleaseTree(
  downloadUrl: string,
  { fetchImpl }: { fetchImpl?: typeof fetch } = {},
): Promise<{ files: Tree['files']; modes: Record<string, number> }> {
  const fetchFn = fetchImpl ?? globalThis.fetch
  const response = await fetchFn(downloadUrl, {
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'User-Agent': 'agentweave-cli' },
  })
  if (!response.ok) {
    throw new Error(
      `下载 GitHub Release 归档失败（HTTP ${response.status}）：${downloadUrl}`,
    )
  }
  const buf = await readBoundedResponseBuffer(response)
  return readTarGzTree(buf)
}
