import {
  BUILD_MANIFEST_FILE,
  BUILD_MANIFEST_VERSION,
  INSTALL_API_VERSION,
  SUPPORTED_BUILD_MANIFEST_VERSIONS,
  SUPPORTED_INSTALL_API_VERSIONS,
  type BuildManifest,
} from '@agentweave/protocol'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { extractTarGzFile } from './archive.js'
import {
  acquireArchiveUrlSource,
  acquireGitHubReleaseSource,
  isArchivePath,
  isArchiveUrl,
  parseGitHubRepo,
} from './release.js'

const exec = promisify(execFile)

const GITHUB_SHORTHAND = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u
const REMOTE_URL_PATTERN = /^(?:https?:\/\/|ssh:\/\/|git@|file:\/\/)/iu

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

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

export type ResolvedSourceRoot = {
  root: string
  remote: boolean
  sourceKind?: InstallSourceKind
  displaySource: string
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
      try {
        await extractTarGzFile(localCandidate, extractDir)
      } catch (error) {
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
  if (!options.ref?.trim() && githubRepo) {
    const autoRelease = await acquireGitHubReleaseSource({
      owner: githubRepo.owner,
      repo: githubRepo.repo,
      explicit: false,
      fetchImpl: options.fetchImpl,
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

  const gitArgs = ['clone', '--depth', '1']
  if (options.ref?.trim()) {
    gitArgs.push('--branch', options.ref.trim())
  }
  gitArgs.push('--', repoUrl, cloneDir)

  try {
    await exec('git', gitArgs, {
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
  } catch (error) {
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
    cleanup,
  }
}

export type LoadedBuildArtifacts = {
  buildDir: string
  manifestPath: string
  manifest: BuildManifest
}

function validateBuildManifest(
  raw: unknown,
  manifestPath: string,
): BuildManifest {
  if (!isRecord(raw)) {
    throw new Error(`构建清单格式无效（不是 JSON 对象）：${manifestPath}`)
  }
  if (
    typeof raw.version !== 'number' ||
    !(SUPPORTED_BUILD_MANIFEST_VERSIONS as readonly number[]).includes(
      raw.version,
    )
  ) {
    const upgradeHint =
      typeof raw.version === 'number' && raw.version > BUILD_MANIFEST_VERSION
        ? '，请运行 npx @agentweave/install@latest 升级安装器后重试'
        : ''
    throw new Error(
      `不支持的构建清单版本（version=${String(raw.version)}，当前仅支持 v${SUPPORTED_BUILD_MANIFEST_VERSIONS.join(' / v')}）${upgradeHint}：${manifestPath}`,
    )
  }
  if (raw.installApiVersion !== undefined) {
    if (
      typeof raw.installApiVersion !== 'number' ||
      !Number.isInteger(raw.installApiVersion) ||
      !(SUPPORTED_INSTALL_API_VERSIONS as readonly number[]).includes(
        raw.installApiVersion,
      )
    ) {
      const upgradeHint =
        typeof raw.installApiVersion === 'number' &&
        raw.installApiVersion > INSTALL_API_VERSION
          ? '，请运行 npx @agentweave/install@latest 升级安装器后重试'
          : ''
      throw new Error(
        `不支持的安装协议版本（installApiVersion=${String(raw.installApiVersion)}，当前仅支持 v${SUPPORTED_INSTALL_API_VERSIONS.join(' / v')}）${upgradeHint}：${manifestPath}`,
      )
    }
  }
  if (typeof raw.pluginName !== 'string' || !raw.pluginName.trim()) {
    throw new Error(`构建清单缺少 pluginName：${manifestPath}`)
  }
  if (!Array.isArray(raw.targets) || !raw.targets.length) {
    throw new Error(`构建清单中没有可安装的平台产物：${manifestPath}`)
  }
  for (const [index, entry] of raw.targets.entries()) {
    if (
      !isRecord(entry) ||
      typeof entry.targetId !== 'string' ||
      !entry.targetId.trim() ||
      typeof entry.dir !== 'string' ||
      !entry.dir.trim()
    ) {
      throw new Error(`构建清单 targets[${index}] 格式无效：${manifestPath}`)
    }
  }
  return raw as unknown as BuildManifest
}

export async function loadBuildArtifacts(
  root: string,
  subDir?: string,
): Promise<LoadedBuildArtifacts> {
  const absRoot = resolve(root)
  let manifestPath: string | undefined

  if (subDir?.trim()) {
    const cleaned = subDir.trim().replace(/\\/g, '/')
    if (
      cleaned.startsWith('/') ||
      /^[A-Za-z]:/u.test(cleaned) ||
      cleaned.split('/').includes('..')
    ) {
      throw new Error(`--dir 必须是仓库内的安全相对路径：${subDir}`)
    }
    const candidate =
      basename(cleaned) === BUILD_MANIFEST_FILE
        ? resolve(absRoot, cleaned)
        : resolve(absRoot, cleaned, BUILD_MANIFEST_FILE)
    if (await pathExists(candidate)) {
      manifestPath = candidate
    } else {
      throw new Error(
        `在指定目录「${subDir}」下未找到 Core 构建清单（${BUILD_MANIFEST_FILE}）`,
      )
    }
  } else {
    const directCandidates = [
      join(absRoot, BUILD_MANIFEST_FILE),
      join(absRoot, 'dist', BUILD_MANIFEST_FILE),
    ]
    for (const candidate of directCandidates) {
      if (await pathExists(candidate)) {
        manifestPath = candidate
        break
      }
    }
    if (!manifestPath) {
      // Check one level deep in case user configured a custom outDir (e.g. `out/` or `build/`)
      const entries = await readdir(absRoot, { withFileTypes: true })
      const found: string[] = []
      for (const entry of entries.sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (
          !entry.isDirectory() ||
          entry.name.startsWith('.') ||
          entry.name === 'node_modules'
        ) {
          continue
        }
        const candidate = join(absRoot, entry.name, BUILD_MANIFEST_FILE)
        if (await pathExists(candidate)) {
          found.push(candidate)
        }
      }
      if (found.length === 1) {
        manifestPath = found[0]
      } else if (found.length > 1) {
        const dirs = found.map((p) => basename(dirname(p))).join('、')
        throw new Error(
          `发现多个构建产物目录（${dirs}），请使用 --dir 明确指定要消费的目录`,
        )
      }
    }
  }

  if (!manifestPath) {
    throw new Error(
      `未找到 Core 构建产物（${BUILD_MANIFEST_FILE}）。@agentweave/install 仅安装经 @agentweave/core 构建生成的平台成品包，请先在插件仓库中运行 agentweave-core build。`,
    )
  }

  let parsed: unknown
  try {
    const rawText = await readFile(manifestPath, 'utf8')
    parsed = JSON.parse(rawText.replace(/^\uFEFF/u, ''))
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    throw new Error(`无法解析构建清单 ${manifestPath}：${msg}`, {
      cause: error,
    })
  }

  const manifest = validateBuildManifest(parsed, manifestPath)
  return {
    buildDir: dirname(manifestPath),
    manifestPath,
    manifest,
  }
}
