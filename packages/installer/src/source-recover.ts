import {
  BUILD_MANIFEST_FILE,
  type OperationProgressReporter,
} from '@agentweave/protocol'
import {
  BuildManifestNotFoundError,
  loadBuildArtifacts,
  type LoadedBuildArtifacts,
} from './manifest-loader.js'
import { acquireGitHubReleaseSource } from './release.js'
import type { ResolvedSourceRoot } from './source.js'

/**
 * Loads `agentweave-build.json` from an acquired source. When a bare GitHub repo
 * auto-probed Release and fell back to `git clone`, but the default branch only has
 * source code:
 * - if the Release probe failed due to network/5xx error, surfaces the actual probe error;
 * - if the default Release asset URL returned 404, performs a single GitHub Releases API
 *   fallback so custom `*.agentweave.tar.gz` assets are discovered automatically.
 */
export async function loadOrRecoverBuildArtifacts(options: {
  acquired: ResolvedSourceRoot
  subDir?: string
  interactive?: boolean
  prompt?: (question: string) => Promise<string>
  log?: (line: string) => void
  fetchImpl?: typeof fetch
  retryDelaysMs?: readonly number[]
  onProgress?: OperationProgressReporter
}): Promise<{
  acquired: ResolvedSourceRoot
  artifacts: LoadedBuildArtifacts
}> {
  try {
    const artifacts = await loadBuildArtifacts(
      options.acquired.root,
      options.subDir,
    )
    return { acquired: options.acquired, artifacts }
  } catch (error) {
    if (
      !(error instanceof BuildManifestNotFoundError) ||
      !options.acquired.autoReleaseMiss
    ) {
      throw error
    }

    const miss = options.acquired.autoReleaseMiss
    if (miss.kind === 'error') {
      throw new Error(
        `自动拉取 GitHub Release 归档失败（${miss.detail}），已回退克隆仓库默认分支，但默认分支未包含预构建产物（${BUILD_MANIFEST_FILE}）。请检查网络后重试，或使用 --release 显式从 Release 安装。`,
        { cause: error },
      )
    }

    if (!options.subDir?.trim()) {
      let apiRelease: ResolvedSourceRoot | null
      try {
        apiRelease = await acquireGitHubReleaseSource({
          owner: miss.owner,
          repo: miss.repo,
          explicit: true,
          skipDirectProbe: true,
          interactive: options.interactive,
          prompt: options.prompt,
          log: options.log,
          fetchImpl: options.fetchImpl,
          retryDelaysMs: options.retryDelaysMs,
          onProgress: options.onProgress,
        })
      } catch (apiError) {
        const apiDetail =
          apiError instanceof Error ? apiError.message : String(apiError)
        if (
          apiDetail.includes('--asset') ||
          apiDetail.includes('已取消安装') ||
          apiDetail.includes('无效的 Release 资产选项') ||
          apiDetail.includes('npx @agentweave/install@latest')
        ) {
          throw apiError
        }
        throw new Error(
          `未找到 Core 构建产物（${BUILD_MANIFEST_FILE}）：仓库默认分支未提交预构建产物，且未获取到可用的 GitHub Release 归档（${apiDetail}）。若产物发布在独立分支或指定标签，请使用 --ref <分支/标签> 或 --release --ref <tag>。`,
          { cause: apiError },
        )
      }
      if (apiRelease) {
        let artifacts: LoadedBuildArtifacts
        try {
          artifacts = await loadBuildArtifacts(apiRelease.root)
        } catch (loadErr) {
          await apiRelease.cleanup().catch(() => {})
          if (loadErr instanceof BuildManifestNotFoundError) {
            throw new Error(
              `未找到 Core 构建产物（${BUILD_MANIFEST_FILE}）：仓库默认分支与 GitHub Release 归档中均未找到构建清单。若产物发布在独立分支或指定标签，请使用 --ref <分支/标签> 或 --release --ref <tag>。`,
              { cause: loadErr },
            )
          }
          throw loadErr
        }
        await options.acquired.cleanup().catch(() => {})
        return { acquired: apiRelease, artifacts }
      }
    }

    throw error
  }
}
