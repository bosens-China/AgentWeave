import type { OperationProgressReporter } from '@agentweave/protocol'
import { execFileCrossPlatform } from '@agentweave/protocol/node'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { extractTarGzFile, isInstallerExtractablePath } from './archive.js'
import {
  acquireArchiveUrlSource,
  acquireGitHubReleaseSource,
  isArchivePath,
  isArchiveUrl,
  parseGitHubRepo,
  type AutoProbeMiss,
} from './release.js'

export {
  BuildManifestNotFoundError,
  loadBuildArtifacts,
  type LoadedBuildArtifacts,
} from './manifest-loader.js'
export { loadOrRecoverBuildArtifacts } from './source-recover.js'

const GITHUB_SHORTHAND = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u
const REMOTE_URL_PATTERN = /^(?:https?:\/\/|ssh:\/\/|git@|file:\/\/)/iu

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath)
    return true
  } catch {
    return false
  }
}

export function isRemoteSource(source: string): boolean {
  const trimmed = source.trim()
  if (REMOTE_URL_PATTERN.test(trimmed)) return true
  if (
    GITHUB_SHORTHAND.test(trimmed) &&
    !trimmed.startsWith('.') &&
    !trimmed.startsWith('/')
  ) {
    return true
  }
  return false
}

export function normalizeGitUrl(source: string): string {
  const trimmed = source.trim()
  if (REMOTE_URL_PATTERN.test(trimmed)) return trimmed
  if (GITHUB_SHORTHAND.test(trimmed)) {
    return `https://github.com/${trimmed}.git`
  }
  return trimmed
}

export type InstallSourceKind = 'local' | 'archive' | 'release' | 'git'

export type AutoReleaseProbeMiss = AutoProbeMiss & {
  owner: string
  repo: string
}

export type ResolvedSourceRoot = {
  root: string
  remote: boolean
  sourceKind?: InstallSourceKind
  displaySource: string
  autoReleaseMiss?: AutoReleaseProbeMiss
  cleanup: () => Promise<void>
}

export type AcquireInstallSourceOptions = {
  source: string
  cwd?: string
  ref?: string
  release?: boolean
  asset?: string
  interactive?: boolean
  prompt?: (question: string) => Promise<string>
  log?: (line: string) => void
  fetchImpl?: typeof fetch
  retryDelaysMs?: readonly number[]
  onProgress?: OperationProgressReporter
}

export async function acquireInstallSource(
  options: AcquireInstallSourceOptions,
): Promise<ResolvedSourceRoot> {
  const cwd = resolve(options.cwd ?? process.cwd())
  const trimmed = options.source.trim()
  if (!trimmed) {
    throw new Error('请指定远程仓库地址、本地构建目录或 .tar.gz 归档文件')
  }

  const explicitRelease =
    options.release === true || Boolean(options.asset?.trim())

  // 1. Prefer existing local directory or local `.tar.gz` / `.tgz` archive.
  const localCandidate = resolve(cwd, trimmed)
  if (!REMOTE_URL_PATTERN.test(trimmed) && (await pathExists(localCandidate))) {
    if (explicitRelease) {
      throw new Error(
        '--release / --asset 仅适用于 GitHub 远程仓库，不能用于本地路径',
      )
    }
    const info = await stat(localCandidate)
    if (info.isDirectory()) {
      options.onProgress?.({
        phase: 'acquire',
        status: 'success',
        message: '已定位本地构建目录',
      })
      return {
        root: localCandidate,
        remote: false,
        sourceKind: 'local',
        displaySource: localCandidate,
        cleanup: async () => {},
      }
    }
    if (info.isFile() && isArchivePath(localCandidate)) {
      const tempRoot = await mkdtemp(join(tmpdir(), 'agentweave-install-'))
      const extractDir = join(tempRoot, 'bundle')
      const cleanup = async () => {
        await rm(tempRoot, { recursive: true, force: true })
      }
      const startedAt = Date.now()
      options.onProgress?.({
        phase: 'acquire',
        status: 'start',
        message: '正在解压本地归档',
      })
      try {
        await extractTarGzFile(localCandidate, extractDir, {
          pathFilter: isInstallerExtractablePath,
        })
        options.onProgress?.({
          phase: 'acquire',
          status: 'success',
          message: '已解压本地归档',
          durationMs: Date.now() - startedAt,
        })
      } catch (error) {
        options.onProgress?.({
          phase: 'acquire',
          status: 'error',
          message: '解压本地归档失败',
          durationMs: Date.now() - startedAt,
        })
        await cleanup()
        throw error
      }
      return {
        root: extractDir,
        remote: false,
        sourceKind: 'archive',
        displaySource: localCandidate,
        cleanup,
      }
    }
    throw new Error(
      `本地路径不是目录或受支持的 .tar.gz / .tgz 归档文件：${trimmed}`,
    )
  }

  // 2. Direct remote `.tar.gz` / `.tgz` URL (works with any HTTPS host).
  if (isArchiveUrl(trimmed)) {
    return acquireArchiveUrlSource({
      url: trimmed,
      fetchImpl: options.fetchImpl,
      retryDelaysMs: options.retryDelaysMs,
      onProgress: options.onProgress,
    })
  }

  // 3. Explicit GitHub Release mode (`--release` or `--asset`).
  const githubRepo = parseGitHubRepo(trimmed)
  if (explicitRelease) {
    if (!githubRepo) {
      throw new Error(
        `--release / --asset 仅支持 GitHub 仓库地址（如 owner/repo 或 https://github.com/owner/repo）：${trimmed}`,
      )
    }
    const resolved = await acquireGitHubReleaseSource({
      owner: githubRepo.owner,
      repo: githubRepo.repo,
      ref: options.ref,
      asset: options.asset,
      explicit: true,
      interactive: options.interactive,
      prompt: options.prompt,
      log: options.log,
      fetchImpl: options.fetchImpl,
      retryDelaysMs: options.retryDelaysMs,
      onProgress: options.onProgress,
    })
    if (!resolved) {
      throw new Error(`未能从 GitHub Release 获取构建产物：${trimmed}`)
    }
    return resolved
  }

  if (!isRemoteSource(trimmed)) {
    throw new Error(
      `找不到本地目录或归档文件，且不是有效的远程 Git 仓库地址：${trimmed}`,
    )
  }

  // 4. Auto mode for bare GitHub repo (no `--ref`): try zero-API-quota Release direct URL first,
  //    then fall back transparently to shallow `git clone` of default branch.
  let autoReleaseMiss: AutoReleaseProbeMiss | undefined
  if (!options.ref?.trim() && githubRepo) {
    const autoRelease = await acquireGitHubReleaseSource({
      owner: githubRepo.owner,
      repo: githubRepo.repo,
      explicit: false,
      fetchImpl: options.fetchImpl,
      retryDelaysMs: options.retryDelaysMs,
      onAutoProbeMissed: (miss) => {
        autoReleaseMiss = {
          ...miss,
          owner: githubRepo.owner,
          repo: githubRepo.repo,
        }
      },
      onProgress: options.onProgress,
    })
    if (autoRelease) {
      return autoRelease
    }
  }

  // 5. Git shallow clone (default branch or explicit `--ref` branch/tag).
  const repoUrl = normalizeGitUrl(trimmed)
  const tempRoot = await mkdtemp(join(tmpdir(), 'agentweave-install-'))
  const cloneDir = join(tempRoot, 'repo')
  const cleanup = async () => {
    await rm(tempRoot, { recursive: true, force: true })
  }

  const gitArgs = ['-c', 'core.autocrlf=false', 'clone', '--depth', '1']
  if (options.ref?.trim()) {
    gitArgs.push('--branch', options.ref.trim())
  }
  gitArgs.push('--', repoUrl, cloneDir)

  const startedAt = Date.now()
  options.onProgress?.({
    phase: 'acquire',
    status: 'start',
    message: `正在克隆远程仓库 ${repoUrl}`,
  })
  try {
    await execFileCrossPlatform('git', gitArgs, {
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    options.onProgress?.({
      phase: 'acquire',
      status: 'success',
      message: `已克隆远程仓库 ${repoUrl}`,
      durationMs: Date.now() - startedAt,
    })
  } catch (error) {
    options.onProgress?.({
      phase: 'acquire',
      status: 'error',
      message: `拉取远程仓库失败 ${repoUrl}`,
      durationMs: Date.now() - startedAt,
    })
    await cleanup()
    const detail =
      error &&
      typeof error === 'object' &&
      'stderr' in error &&
      typeof error.stderr === 'string' &&
      error.stderr.trim()
        ? error.stderr.trim()
        : error instanceof Error
          ? error.message
          : String(error)
    throw new Error(`拉取远程仓库失败（${repoUrl}）：${detail}`, {
      cause: error,
    })
  }

  return {
    root: cloneDir,
    remote: true,
    sourceKind: 'git',
    displaySource: repoUrl,
    ...(autoReleaseMiss && { autoReleaseMiss }),
    cleanup,
  }
}
