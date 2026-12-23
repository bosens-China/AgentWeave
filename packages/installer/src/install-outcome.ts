import type { BuildInstallMethod } from '@agentweave/protocol'
import type {
  InstallFromManifestResult,
  InstalledTargetOutcome,
} from './execute.js'
import { formatSkillShadowConflict } from './skill-conflicts.js'

export type InstallFailure = {
  targetId: string
  pluginName: string
  message: string
  code?: string
  syscall?: string
  path?: string
}

export function describeFailure(
  targetId: string,
  pluginName: string,
  error: unknown,
): InstallFailure {
  const { code, syscall, path } = (
    error instanceof Error ? error : {}
  ) as NodeJS.ErrnoException
  const message = error instanceof Error ? error.message : String(error)
  return { targetId, pluginName, message, code, syscall, path }
}

export class InstallFailed extends Error {
  constructor(readonly result: InstallFromManifestResult) {
    super(
      result.failures
        ?.map((f) => `${f.targetId} · ${f.pluginName} 更新失败：${f.message}`)
        .join('\n'),
    )
  }
}

function logTargetNotices(
  item: InstalledTargetOutcome,
  log: (line: string) => void,
): void {
  const conflicts = item.skillConflicts ?? []
  const conflictMessages = new Set(conflicts.map(formatSkillShadowConflict))
  for (const w of item.warnings) {
    if (conflictMessages.has(w)) continue
    log(`    提示  ${w}`)
  }
  for (const conflict of conflicts) {
    log(`    冲突  ${formatSkillShadowConflict(conflict)}`)
  }
}

export function logInstallSummary(
  result: InstallFromManifestResult,
  options: {
    dryRun: boolean
    methodLabel: Record<BuildInstallMethod, string>
    log: (line: string) => void
  },
): void {
  const { dryRun, methodLabel, log } = options
  if (dryRun) {
    log('预览模式（未写入文件）：')
    for (const item of result.results) {
      log(
        `  ${item.targetName} (${item.targetId}) · ${item.pluginName} · ${methodLabel[item.method]} · ${item.filesWritten} 个文件 → ${item.paths.join(', ')}`,
      )
      logTargetNotices(item, log)
    }
  } else if (!result.results.length && result.failures?.length) {
    log('安装未完成，未写入任何目标：')
  } else {
    log(
      result.failures?.length
        ? `安装结果（成功 ${result.results.length} 项，失败 ${result.failures.length} 项）：`
        : `已完成全局安装（${result.plugins.join('、')}）：`,
    )
    for (const item of result.results) {
      log(
        `  ✓ ${item.targetName} (${item.targetId}) · ${item.pluginName} · ${item.filesWritten} 个文件 → ${item.paths.join(', ')}`,
      )
      logTargetNotices(item, log)
    }
  }
  if (result.failures?.length) {
    for (const failure of result.failures) {
      log(`  ✗ ${failure.targetId} · ${failure.pluginName}：${failure.message}`)
    }
    if (!dryRun) {
      const failedTargets = [
        ...new Set(result.failures.map((f) => f.targetId)),
      ].join(',')
      log(
        `提示：检查权限或退出占用程序后，可仅重试失败平台（-t ${failedTargets}）。`,
      )
    }
  }
  if (result.cleanupPending) {
    log(
      '提示：仍有旧插件或空目录暂被占用，稍后可运行 npx @agentweave/install cleanup --all 清理。',
    )
  }
}
