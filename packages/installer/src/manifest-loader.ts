import {
  BUILD_MANIFEST_FILE,
  BUILD_MANIFEST_VERSION,
  INSTALL_API_VERSION,
  SUPPORTED_BUILD_MANIFEST_VERSIONS,
  SUPPORTED_INSTALL_API_VERSIONS,
  type BuildManifest,
} from '@agentweave/protocol'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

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

export class BuildManifestNotFoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BuildManifestNotFoundError'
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
    const maxSupportedVersion = Math.max(...SUPPORTED_BUILD_MANIFEST_VERSIONS)
    const upgradeHint =
      typeof raw.version === 'number' &&
      raw.version > Math.max(BUILD_MANIFEST_VERSION, maxSupportedVersion)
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
    throw new BuildManifestNotFoundError(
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
