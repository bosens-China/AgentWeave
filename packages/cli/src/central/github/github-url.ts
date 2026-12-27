import {
  RELEASE_BUNDLE_FILE,
  type GithubSourceMode,
  type GithubSourceOptions,
} from '@agentweave/protocol'
import { createHash } from 'node:crypto'
import { validFilePath, validSegment } from '../../adapters/files.js'

export type ParsedGithubSource = {
  id: string
  url: string
  remote: string
  owner: string
  repo: string
  mode?: string
  selector: string
  sourceMode: GithubSourceMode
  ref?: string
  asset?: string
  subPath?: string
  directArchiveUrl?: string
}

export type GithubSnapshot = ParsedGithubSource & {
  revision: string
  path: string
  downloadUrl?: string
}

const commitPattern = /^[0-9a-f]{40}$/u
const GITHUB_SHORTHAND = /^([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)$/u

function normalizeSubPath(raw?: string): string | undefined {
  const cleaned = raw
    ?.trim()
    .replace(/\\/gu, '/')
    .replace(/^\/+|\/+$/gu, '')
  if (!cleaned) return undefined
  if (!validFilePath(cleaned)) {
    throw new Error(`子目录路径不合法：${raw}`)
  }
  return cleaned
}

export function buildGithubSourceId(
  canonical: string,
  meta: {
    sourceMode?: GithubSourceMode
    ref?: string
    asset?: string
    subPath?: string
  },
): string {
  const hasRelease = meta.sourceMode === 'release' || Boolean(meta.asset)
  const normalizedAsset =
    meta.asset && meta.asset !== RELEASE_BUNDLE_FILE ? meta.asset : ''
  const parts = hasRelease
    ? [canonical, 'release', meta.ref ?? '', normalizedAsset]
    : meta.ref || meta.subPath
      ? [canonical, 'git', meta.ref ?? '', meta.subPath ?? '']
      : [canonical]
  return createHash('sha256')
    .update(parts.length === 1 ? parts[0] : JSON.stringify(parts))
    .digest('hex')
    .slice(0, 24)
}

export function parseGithubUrl(
  value: string,
  options: GithubSourceOptions = {},
): ParsedGithubSource {
  const trimmed = value.trim()
  const shorthand = GITHUB_SHORTHAND.exec(trimmed)
  const normalizedInput = shorthand
    ? `https://github.com/${shorthand[1]}/${shorthand[2]}`
    : trimmed

  let url
  try {
    url = new URL(normalizedInput)
  } catch {
    throw new Error(
      '请输入有效的 GitHub 地址（如 owner/repo 或 https://github.com/owner/repo）',
    )
  }
  if (
    url.protocol !== 'https:' ||
    !['github.com', 'www.github.com'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.port
  )
    throw new Error('请输入有效的 GitHub HTTPS 地址')
  const parts = url.pathname.replace(/^\//u, '').replace(/\/$/u, '').split('/')
  const optRef = options.ref?.trim() || undefined
  const optAsset = options.asset?.trim() || undefined
  const optSubPath = normalizeSubPath(options.subPath)
  const optMode: GithubSourceMode =
    options.mode ??
    (optAsset ? 'release' : optRef || optSubPath ? 'git' : 'auto')

  try {
    const owner = decodeURIComponent(parts[0] ?? '').toLowerCase()
    const repo = decodeURIComponent(parts[1] ?? '')
      .replace(/\.git$/iu, '')
      .toLowerCase()
    if (
      !/^[a-z\d-]+$/u.test(owner) ||
      !/^[a-z\d_.-]+$/u.test(repo) ||
      !validSegment(repo)
    ) {
      throw new Error('invalid owner/repo')
    }

    const base = `https://github.com/${owner}/${repo}`
    const segment2 = parts[2]

    if (segment2 === 'releases') {
      let releaseRef = optRef
      let releaseAsset = optAsset
      let directArchiveUrl: string | undefined
      if (parts[3] === 'tag' && parts[4]) {
        releaseRef = releaseRef ?? decodeURIComponent(parts.slice(4).join('/'))
      } else if (parts[3] === 'download' && parts[4] && parts[5]) {
        const urlRef = decodeURIComponent(parts[4])
        const urlAsset = decodeURIComponent(parts.slice(5).join('/'))
        releaseRef = releaseRef ?? urlRef
        releaseAsset = releaseAsset ?? urlAsset
        if (
          (!optRef || optRef === urlRef) &&
          (!optAsset || optAsset === urlAsset)
        ) {
          directArchiveUrl = url.href
        }
      } else if (parts[3] === 'latest' && parts[4] === 'download' && parts[5]) {
        const urlAsset = decodeURIComponent(parts.slice(5).join('/'))
        releaseAsset = releaseAsset ?? urlAsset
        if (!optRef && (!optAsset || optAsset === urlAsset)) {
          directArchiveUrl = url.href
        }
      } else if (parts.length > 3 && parts[3] !== 'latest') {
        throw new Error('invalid release url')
      }
      return {
        id: buildGithubSourceId(base, {
          sourceMode: 'release',
          ref: releaseRef,
          asset: releaseAsset,
        }),
        url: base,
        remote: `${base}.git`,
        owner,
        repo,
        mode: undefined,
        selector: '',
        sourceMode: 'release',
        ...(releaseRef && { ref: releaseRef }),
        ...(releaseAsset && { asset: releaseAsset }),
        ...(directArchiveUrl && { directArchiveUrl }),
      }
    }

    const mode = segment2
    const selector = parts.slice(3).map(decodeURIComponent).join('/')
    if (
      parts.length === 2 ||
      (['tree', 'blob'].includes(mode) && selector && validFilePath(selector))
    ) {
      const canonical = mode
        ? `${base}/${mode}/${selector.split('/').map(encodeURIComponent).join('/')}`
        : base
      const effectiveMode: GithubSourceMode = mode ? 'git' : optMode
      return {
        id: buildGithubSourceId(canonical, {
          sourceMode: effectiveMode,
          ref: mode ? undefined : optRef,
          asset: effectiveMode === 'release' ? optAsset : undefined,
          subPath: mode ? undefined : optSubPath,
        }),
        url: canonical,
        remote: `${base}.git`,
        owner,
        repo,
        mode,
        selector,
        sourceMode: effectiveMode,
        ...(!mode && optRef && { ref: optRef }),
        ...(effectiveMode === 'release' && optAsset && { asset: optAsset }),
        ...(!mode &&
          effectiveMode !== 'release' &&
          optSubPath && { subPath: optSubPath }),
      }
    }
  } catch {
    // GitHub links contain URL-encoded path segments.
  }
  throw new Error('GitHub 地址应指向仓库、分支目录、Release 或受支持的资源文件')
}

export function resolveGithubRevision(
  source: ParsedGithubSource,
  refs: Map<string, string>,
): GithubSnapshot {
  if (!source.mode) {
    if (source.ref) {
      const ref = source.ref
      const revision =
        refs.get(`refs/heads/${ref}`) ??
        refs.get(`refs/tags/${ref}^{}`) ??
        refs.get(`refs/tags/${ref}`) ??
        (commitPattern.test(ref) ? ref : undefined)
      if (revision) {
        return {
          ...source,
          sourceMode: 'git',
          revision,
          path: source.subPath ?? '',
        }
      }
      throw new Error(`GitHub 仓库中找不到分支、标签或提交：${ref}`)
    }
    const revision = refs.get('HEAD')
    if (revision) {
      return {
        ...source,
        sourceMode: 'git',
        revision,
        path: source.subPath ?? '',
      }
    }
    throw new Error('GitHub 仓库没有可读取的默认分支')
  }
  const chunks = source.selector.split('/')
  for (let size = chunks.length; size > 0; size -= 1) {
    const ref = chunks.slice(0, size).join('/')
    const revision =
      refs.get(`refs/heads/${ref}`) ??
      refs.get(`refs/tags/${ref}^{}`) ??
      refs.get(`refs/tags/${ref}`) ??
      (commitPattern.test(ref) ? ref : undefined)
    if (revision) {
      const path = chunks.slice(size).join('/')
      if (source.mode === 'blob' && !path) break
      return { ...source, sourceMode: 'git', revision, path }
    }
  }
  throw new Error('GitHub 地址中的分支、标签或提交不可读取')
}
