import {
  RELEASE_BUNDLE_FILE,
  type CompositionLockEntry,
} from '@agentweave/protocol'
import { posix } from 'node:path'
import { serializePluginSource } from '../source/source.js'
import type { CoreTree, PluginSource } from '../types.js'
import { fetchGitPluginSource, listRemoteGitRefs } from './remote-git.js'
import { selectRemoteRevision } from './remote-semver.js'
import { extractSourcesFromArchiveBuffer } from './snapshot.js'
import type { ResolvedPluginImport } from './spec.js'

export { selectRemoteRevision } from './remote-semver.js'

const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
const MAX_REDIRECTS = 5

export type RemoteImportResolution = {
  channel: 'release' | 'git'
  source: PluginSource
  tree: CoreTree
  version?: string
  resolvedRef?: string
  commit?: string
  archiveUrl?: string
}

function githubReleaseArchiveUrl(
  owner: string,
  repo: string,
  tag?: string,
): string {
  if (tag) {
    return `https://github.com/${owner}/${repo}/releases/download/${encodeURIComponent(tag)}/${RELEASE_BUNDLE_FILE}`
  }
  return `https://github.com/${owner}/${repo}/releases/latest/download/${RELEASE_BUNDLE_FILE}`
}

async function readBoundedResponseBuffer(
  res: Response,
  url: string,
): Promise<Buffer> {
  const contentLength = res.headers.get('content-length')
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10)
    if (Number.isFinite(declared) && declared > MAX_ARCHIVE_BYTES) {
      throw new Error(`Release 归档超出 128 MiB 安全上限：${url}`)
    }
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > MAX_ARCHIVE_BYTES) {
      throw new Error(`Release 归档超出 128 MiB 安全上限：${url}`)
    }
    return buf
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_ARCHIVE_BYTES) {
        await reader.cancel()
        throw new Error(`Release 归档超出 128 MiB 安全上限：${url}`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

async function fetchReleaseArchiveBuffer(
  initialUrl: string,
  fetchImpl: typeof fetch,
): Promise<{ status: number; buffer?: Buffer }> {
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim()
  let currentUrl = initialUrl

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let parsedUrl: URL
    try {
      parsedUrl = new URL(currentUrl)
    } catch {
      throw new Error(`Release 归档地址无效：${currentUrl}`)
    }
    if (parsedUrl.protocol !== 'https:') {
      throw new Error(`Release 归档仅允许通过 HTTPS 下载：${currentUrl}`)
    }
    const headers: Record<string, string> = {
      'User-Agent': 'agentweave-core',
    }
    if (
      token &&
      parsedUrl.protocol === 'https:' &&
      (parsedUrl.hostname === 'github.com' ||
        parsedUrl.hostname === 'api.github.com')
    ) {
      headers.Authorization = `Bearer ${token}`
    }

    const res = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers,
      signal: AbortSignal.timeout(60_000),
    })

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc || hop === MAX_REDIRECTS) {
        throw new Error(`下载 Release 归档重定向次数超限：${initialUrl}`)
      }
      currentUrl = new URL(loc, currentUrl).href
      continue
    }

    if (res.status === 404) {
      return { status: 404 }
    }
    if (!res.ok) {
      throw new Error(
        `下载 Release 归档失败（HTTP ${res.status}）：${initialUrl}`,
      )
    }

    const buf = await readBoundedResponseBuffer(res, initialUrl)
    return { status: res.status, buffer: buf }
  }
  return { status: 404 }
}

function selectPluginFromArchiveSources(
  sources: PluginSource[],
  spec: ResolvedPluginImport,
): PluginSource {
  if (spec.plugin) {
    const exact = sources.find((s) => s.meta.name === spec.plugin)
    if (!exact) {
      throw new Error(
        `Release 归档「${spec.rawSource}」中未找到名为「${spec.plugin}」的子插件（可用：${sources.map((s) => s.meta.name).join('、')}）`,
      )
    }
    return exact
  }
  if (sources.length === 1) return sources[0]
  const repoName = spec.github?.repo ?? posix.basename(spec.rawSource)
  const matchingRepo = sources.find((s) => s.meta.name === repoName)
  if (matchingRepo) return matchingRepo
  throw new Error(
    `Release 归档「${spec.rawSource}」包含多个插件（${sources.map((s) => s.meta.name).join('、')}），请在 imports 配置中通过 plugin 字段指定目标插件`,
  )
}

async function unpackReleaseResolution(
  buffer: Buffer,
  spec: ResolvedPluginImport,
  archiveUrl: string,
  meta: {
    privateDirMap?: Record<string, string>
    fallbackVersion?: string
    resolvedRef?: string
    commit?: string
  },
): Promise<RemoteImportResolution> {
  const sources = await extractSourcesFromArchiveBuffer(buffer, {
    privateDirMap: meta.privateDirMap,
    label: `Release 归档（${spec.rawSource}）`,
  })
  const chosen = selectPluginFromArchiveSources(sources, spec)
  if (!chosen.meta.version && meta.fallbackVersion) {
    chosen.meta.version = meta.fallbackVersion
  }
  return {
    channel: 'release',
    source: chosen,
    tree: serializePluginSource(chosen),
    version: chosen.meta.version,
    ...(meta.resolvedRef && { resolvedRef: meta.resolvedRef }),
    ...(meta.commit && { commit: meta.commit }),
    archiveUrl,
  }
}

export async function fetchRemoteImport(
  spec: ResolvedPluginImport,
  options?: {
    locked?: CompositionLockEntry
    privateDirMap?: Record<string, string>
    fetchImpl?: typeof fetch
  },
): Promise<RemoteImportResolution> {
  if (!spec.remoteUrl) {
    throw new Error(`远程导入项缺少 remoteUrl：${spec.label}`)
  }
  const fetchFn = options?.fetchImpl ?? globalThis.fetch
  const fallbackId =
    spec.plugin ??
    spec.github?.repo ??
    posix.basename(spec.rawSource).replace(/\.git$/iu, '')
  const includeSkills = Array.isArray(spec.include?.skills)
    ? spec.include.skills
    : undefined

  if (options?.locked) {
    const locked = options.locked
    if (locked.channel === 'release' && locked.archiveUrl) {
      const dl = await fetchReleaseArchiveBuffer(locked.archiveUrl, fetchFn)
      if (!dl.buffer) {
        throw new Error(
          `锁文件记录的 Release 归档不存在（404）：${locked.archiveUrl}，请运行 agentweave-core update 更新锁文件`,
        )
      }
      return unpackReleaseResolution(dl.buffer, spec, locked.archiveUrl, {
        privateDirMap: options.privateDirMap,
        fallbackVersion: locked.version,
        resolvedRef: locked.resolvedRef,
        commit: locked.commit,
      })
    }
    if (locked.channel === 'git' && locked.commit) {
      const source = await fetchGitPluginSource({
        remoteUrl: spec.remoteUrl,
        revision: locked.commit,
        subDir: spec.dir,
        pluginName: spec.plugin,
        fallbackId,
        includeSkills,
        privateDirMap: options.privateDirMap,
      })
      return {
        channel: 'git',
        source,
        tree: serializePluginSource(source),
        version: source.meta.version ?? locked.version,
        resolvedRef: locked.resolvedRef,
        commit: locked.commit,
      }
    }
  }

  if (
    spec.mode === 'release' &&
    spec.github &&
    !spec.dir &&
    !spec.versionRange
  ) {
    const archiveUrl = githubReleaseArchiveUrl(
      spec.github.owner,
      spec.github.repo,
      spec.ref,
    )
    const dl = await fetchReleaseArchiveBuffer(archiveUrl, fetchFn)
    if (!dl.buffer) {
      throw new Error(
        `未找到「${spec.rawSource}」${spec.ref ? `（${spec.ref}）` : ''}的 Release 归档 ${RELEASE_BUNDLE_FILE}`,
      )
    }
    return unpackReleaseResolution(dl.buffer, spec, archiveUrl, {
      privateDirMap: options?.privateDirMap,
      resolvedRef: spec.ref,
    })
  }

  const refs = await listRemoteGitRefs(spec.remoteUrl)
  const selected = selectRemoteRevision(spec, refs)

  const canTryRelease =
    Boolean(spec.github) &&
    !spec.dir &&
    spec.mode !== 'git' &&
    (selected.isTag || spec.mode === 'release')

  if (canTryRelease && spec.github) {
    const archiveUrl = githubReleaseArchiveUrl(
      spec.github.owner,
      spec.github.repo,
      selected.isTag ? selected.resolvedRef : undefined,
    )
    const dl = await fetchReleaseArchiveBuffer(archiveUrl, fetchFn)
    if (dl.buffer) {
      return unpackReleaseResolution(dl.buffer, spec, archiveUrl, {
        privateDirMap: options?.privateDirMap,
        fallbackVersion: selected.tagVersion,
        resolvedRef: selected.resolvedRef,
        commit: selected.commit,
      })
    }
    if (spec.mode === 'release') {
      throw new Error(
        `未找到「${spec.rawSource}」${selected.resolvedRef ? `（${selected.resolvedRef}）` : ''}的 Release 归档 ${RELEASE_BUNDLE_FILE}`,
      )
    }
  } else if (spec.mode === 'release') {
    throw new Error(
      `导入项「${spec.label}」显式指定了 mode: "release"，但当前源不是顶层 GitHub 仓库`,
    )
  }

  const source = await fetchGitPluginSource({
    remoteUrl: spec.remoteUrl,
    revision: selected.commit,
    subDir: spec.dir,
    pluginName: spec.plugin,
    fallbackId,
    includeSkills,
    privateDirMap: options?.privateDirMap,
  })
  if (!source.meta.version && selected.tagVersion) {
    source.meta.version = selected.tagVersion
  }
  return {
    channel: 'git',
    source,
    tree: serializePluginSource(source),
    version: source.meta.version,
    resolvedRef: selected.resolvedRef,
    commit: selected.commit,
  }
}
