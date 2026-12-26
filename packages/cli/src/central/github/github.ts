import type { GithubSourceOptions } from '@agentweave/protocol'
import { errorCode } from '../../errors.js'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { validFilePath } from '../../adapters/files.js'
import { loadExternalAdapters } from '../../adapters/external/external.js'
import { discoverResources } from '../plugin/plugin.js'
import {
  downloadGithubReleaseTree,
  inspectGithubRelease,
} from './github-release.js'
import { narrowGithubEntries, selectedScope } from './github-scope.js'
import {
  buildGithubSourceId,
  parseGithubUrl,
  resolveGithubRevision,
  type GithubSnapshot,
} from './github-url.js'

export { narrowGithubEntries, selectedScope } from './github-scope.js'
export {
  parseGithubUrl,
  resolveGithubRevision,
  type GithubSnapshot,
  type ParsedGithubSource,
} from './github-url.js'

const maxBytes = 128 * 1024 * 1024
const maxSelectedBytes = 256 * 1024 * 1024
const maxSelectedFiles = 6000
const commitPattern = /^[0-9a-f]{40}$/u

function git(
  args: string[],
  {
    cwd = tmpdir(),
    input,
    limit = maxBytes,
    timeoutMs = 30_000,
  }: {
    cwd?: string
    input?: string
    limit?: number
    timeoutMs?: number
  } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.toUpperCase().startsWith('GIT_'),
      ),
    )
    Object.assign(env, {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CEILING_DIRECTORIES: cwd,
    })
    const options = [
      '-c',
      'credential.helper=',
      '-c',
      'protocol.allow=never',
      '-c',
      'protocol.https.allow=always',
      '-c',
      'http.followRedirects=false',
    ]
    const child = spawn('git', [...options, ...args], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })
    const chunks: Buffer[] = []
    let size = 0
    let failure: string | undefined
    const timer = setTimeout(() => {
      failure = 'GitHub 请求超时，请稍后重试'
      child.kill()
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      size += chunk.length
      if (size <= limit) chunks.push(chunk)
      else {
        failure = 'GitHub 资源超过大小限制，请指定更小的目录'
        child.kill()
      }
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(
        errorCode(error) === 'ENOENT'
          ? new Error('GitHub 同步需要在 PATH 中安装 Git')
          : error,
      )
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0 || failure)
        reject(
          new Error(
            failure ??
              `无法从 GitHub ${args[0] === 'ls-remote' ? '读取分支信息' : '读取资源'}，请检查地址和网络`,
          ),
        )
      else resolve(Buffer.concat(chunks))
    })
  })
}

export async function inspectGithub(
  url: string,
  options: GithubSourceOptions & { fetchImpl?: typeof fetch } = {},
): Promise<GithubSnapshot> {
  const source = parseGithubUrl(url, options)

  if (
    source.sourceMode === 'release' ||
    (source.sourceMode === 'auto' &&
      !source.mode &&
      !source.ref &&
      !source.subPath)
  ) {
    const inspected = await inspectGithubRelease({
      owner: source.owner,
      repo: source.repo,
      ref: source.ref,
      asset: source.asset,
      explicit: source.sourceMode === 'release',
      fetchImpl: options.fetchImpl,
    })
    if (inspected) {
      return {
        ...source,
        id: buildGithubSourceId(source.url, {
          sourceMode: 'release',
          ref: source.ref,
          asset: source.asset,
        }),
        sourceMode: 'release',
        revision: inspected.revision,
        path: '',
        asset: source.asset ?? inspected.assetName,
        downloadUrl: source.directArchiveUrl ?? inspected.downloadUrl,
      }
    }
  }

  const output = await git(
    [
      'ls-remote',
      '--',
      source.remote,
      ...(source.mode || source.ref ? [] : ['HEAD']),
    ],
    { limit: 4 * 1024 * 1024 },
  )
  const refs = new Map<string, string>()
  for (const line of output.toString('utf8').trim().split('\n')) {
    const [revision, ref] = line.split('\t')
    if (commitPattern.test(revision) && ref) refs.set(ref, revision)
  }
  return resolveGithubRevision(source, refs)
}

function parseSelectedEntries(
  tree: Buffer,
  scope: ReturnType<typeof selectedScope>,
  enforceLimits: boolean,
) {
  const prefix = scope.directory ? `${scope.directory}/` : ''
  const entries = []
  const unsupported = []
  let total = 0
  for (const line of tree.toString('utf8').split('\0')) {
    const tab = line.indexOf('\t')
    if (tab === -1) continue
    const original = line.slice(tab + 1)
    if (
      !original.startsWith(prefix) ||
      (scope.exact && original !== scope.exact)
    )
      continue
    const path = original.slice(prefix.length)
    const [mode, kind, oid, bytes] = line.slice(0, tab).split(/\s+/u)
    if (
      !validFilePath(path) ||
      path.includes('\uFFFD') ||
      kind !== 'blob' ||
      !['100644', '100755'].includes(mode)
    ) {
      unsupported.push(path)
      continue
    }
    const hasSize = bytes !== undefined && bytes !== '-'
    const size = hasSize ? Number(bytes) : 0
    if (enforceLimits) {
      if (hasSize) total += size
      if (total > maxSelectedBytes || entries.length >= maxSelectedFiles)
        throw new Error(
          'GitHub 选区超过 256 MiB 或 6000 个文件，请指定更小的目录',
        )
    }
    entries.push({ path, mode, oid, size })
  }
  return { entries, unsupported }
}

export function selectedEntries(
  tree: Buffer,
  scope: ReturnType<typeof selectedScope>,
) {
  return parseSelectedEntries(tree, scope, true)
}

function extractFiles(
  batch: Buffer,
  entries: ReturnType<typeof selectedEntries>['entries'],
) {
  const files: Record<string, string> = Object.create(null)
  const modes: Record<string, number> = Object.create(null)
  let cursor = 0
  let total = 0
  for (const { path, mode, oid } of entries) {
    const newline = batch.indexOf(10, cursor)
    if (newline === -1)
      throw new Error(`GitHub 返回了不完整的资源：${path}`)
    const header = batch.toString('utf8', cursor, newline)
    const prefix = `${oid} blob `
    if (!header.startsWith(prefix))
      throw new Error(`GitHub 返回了不完整的资源：${path}`)
    const size = Number.parseInt(header.slice(prefix.length), 10)
    if (
      !Number.isFinite(size) ||
      size < 0 ||
      batch[newline + size + 1] !== 10
    )
      throw new Error(`GitHub 返回了不完整的资源：${path}`)
    total += size
    if (total > maxSelectedBytes)
      throw new Error(
        'GitHub 选区超过 256 MiB 或 6000 个文件，请指定更小的目录',
      )
    files[path] = batch.toString('base64', newline + 1, newline + size + 1)
    if (mode === '100755') modes[path] = 0o755
    cursor = newline + size + 2
  }
  return { files, modes }
}

export async function readGithub(
  snapshot: GithubSnapshot,
  {
    repositoryRoot,
    fetchImpl,
  }: { repositoryRoot?: string; fetchImpl?: typeof fetch } = {},
) {
  const externalAdapters = await loadExternalAdapters(repositoryRoot)
  if (snapshot.sourceMode === 'release' && snapshot.downloadUrl) {
    const { files, modes } = await downloadGithubReleaseTree(
      snapshot.downloadUrl,
      { fetchImpl },
    )
    const warnings: string[] = []
    const resources = discoverResources(
      files,
      modes,
      snapshot.repo,
      undefined,
      warnings,
      externalAdapters,
    )
    return { resources, warnings }
  }

  const directory = await mkdtemp(join(tmpdir(), 'agentweave-github-'))
  try {
    await git(['init', '--bare', '--template='], { cwd: directory })
    await git(['remote', 'add', '--', 'origin', snapshot.remote], {
      cwd: directory,
    })
    await git(
      [
        'fetch',
        '--depth=1',
        '--filter=blob:none',
        '--no-tags',
        '--no-recurse-submodules',
        '--no-auto-gc',
        '--',
        'origin',
        snapshot.revision,
      ],
      { cwd: directory, timeoutMs: 60_000 },
    )
    const scope = selectedScope(snapshot, externalAdapters)
    const path = scope.exact ?? scope.directory
    const tree = await git(
      [
        '--literal-pathspecs',
        'ls-tree',
        '--full-tree',
        '-rz',
        'FETCH_HEAD',
        '--',
        ...(path ? [path] : []),
      ],
      {
        cwd: directory,
        limit: 16 * 1024 * 1024,
      },
    )
    const raw = parseSelectedEntries(tree, scope, false)
    const { entries, unsupported } = narrowGithubEntries(
      raw.entries,
      raw.unsupported,
      scope,
      externalAdapters,
    )
    if (entries.length > maxSelectedFiles)
      throw new Error(
        'GitHub 选区超过 256 MiB 或 6000 个文件，请指定更小的目录',
      )
    const unsupportedDefinition = unsupported.find((path) =>
      [
        'SKILL.md',
        'plugin.json',
        'mcp.json',
        '.mcp.json',
        'AGENTS.md',
      ].includes(posix.basename(path)),
    )
    if (unsupportedDefinition)
      throw new Error(`GitHub 资源定义无法复制：${unsupportedDefinition}`)
    let files: Record<string, string> = Object.create(null)
    let modes: Record<string, number> = Object.create(null)
    if (entries.length) {
      const uniqueOids = [...new Set(entries.map(({ oid }) => oid))]
      await git(
        [
          'fetch',
          '--no-tags',
          '--no-write-fetch-head',
          '--no-recurse-submodules',
          '--no-auto-gc',
          '--stdin',
          'origin',
        ],
        {
          cwd: directory,
          input: `${uniqueOids.join('\n')}\n`,
          timeoutMs: 60_000,
        },
      )
      const batch = await git(['cat-file', '--batch'], {
        cwd: directory,
        input: entries.map(({ oid }) => `${oid}\n`).join(''),
        limit: maxSelectedBytes + 512 * 1024,
      })
      ;({ files, modes } = extractFiles(batch, entries))
    }
    const warnings: string[] = []
    const resources = discoverResources(
      files,
      modes,
      scope.name,
      scope.only,
      warnings,
      externalAdapters,
    )
    for (const resource of resources) {
      const path = unsupported.find(
        (entry) =>
          ['skill', 'plugin'].includes(resource.kind) &&
          (!resource.sourcePath || entry.startsWith(`${resource.sourcePath}/`)),
      )
      if (path)
        throw new Error(
          `GitHub 资源「${resource.name}」含有无法复制的路径：${path}`,
        )
    }
    if (scope.exact && unsupported.length)
      throw new Error(`GitHub 资源含有无法复制的路径：${unsupported[0]}`)
    return { resources, warnings }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
