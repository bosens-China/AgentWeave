import type {
  BuildInstallMethod,
  BuildManifest,
  BuildTargetSummary,
} from '@agentweave/protocol'
import { detectInstalledTarget } from './detect.js'

export type DetectedTargetOption = {
  summary: BuildTargetSummary
  detected: boolean
  supported: boolean
  targetName: string
  method: BuildInstallMethod
}

export async function collectDetectedTargets(
  scopedTargets: BuildTargetSummary[],
  home: string,
): Promise<DetectedTargetOption[]> {
  const targetInfoById = new Map<string, DetectedTargetOption>()
  for (const entry of scopedTargets) {
    const plan = entry.install
    const supported = Boolean(plan?.supported)
    const existing = targetInfoById.get(entry.targetId)
    if (!existing) {
      const detected = await detectInstalledTarget(entry.targetId, plan, home)
      targetInfoById.set(entry.targetId, {
        summary: entry,
        detected,
        supported,
        targetName: plan?.targetName ?? entry.targetId,
        method: plan?.method ?? 'unsupported',
      })
      continue
    }
    const detected =
      existing.detected ||
      (await detectInstalledTarget(entry.targetId, plan, home))
    if (!existing.supported && supported) {
      targetInfoById.set(entry.targetId, {
        summary: entry,
        detected,
        supported: true,
        targetName: plan?.targetName ?? existing.targetName,
        method: plan?.method ?? existing.method,
      })
    } else if (detected !== existing.detected) {
      existing.detected = detected
    }
  }
  return [...targetInfoById.values()]
}

export function detectedInstallTargets(
  targetList: DetectedTargetOption[],
): string[] {
  const targets = targetList
    .filter((item) => item.detected && item.supported)
    .map((item) => item.summary.targetId)
  if (!targets.length) {
    throw new Error(
      '未检测到任何本机已安装且支持声明式安装的目标平台，请使用 --target 显式指定',
    )
  }
  return targets
}

export async function promptForInstallTargets(options: {
  manifest: BuildManifest
  targetList: DetectedTargetOption[]
  methodLabel: Record<BuildInstallMethod, string>
  log: (line: string) => void
  ask: (question: string) => Promise<string>
}): Promise<string[] | null> {
  const { manifest, targetList, methodLabel, log, ask } = options
  const pluginLabel = manifest.plugins?.length
    ? manifest.plugins.join('、')
    : `${manifest.pluginName}${manifest.pluginVersion ? ` v${manifest.pluginVersion}` : ''}`
  log(`构建产物：${pluginLabel}`)
  log('可选目标平台：')
  targetList.forEach((item, index) => {
    const status = item.detected ? '已检测' : '未检测到'
    const supportHint = item.supported
      ? methodLabel[item.method]
      : '不支持自动安装'
    log(
      `  ${index + 1}. ${item.targetName} (${item.summary.targetId})  [${status} · ${supportHint}]`,
    )
  })
  const answer = await ask(
    '输入要安装的平台序号或 ID（逗号分隔如 1,3，输入 all 选全部已检测，回车取消）：',
  )
  if (!answer) {
    log('已取消安装。')
    return null
  }
  if (/^all$/i.test(answer)) return detectedInstallTargets(targetList)
  const tokens = [...new Set(answer.split(/[,，\s]+/u).filter(Boolean))]
  return [
    ...new Set(
      tokens.map((token) => {
        const num = Number(token)
        if (Number.isInteger(num) && num >= 1 && num <= targetList.length) {
          return targetList[num - 1].summary.targetId
        }
        const byId = targetList.find((item) => item.summary.targetId === token)
        if (byId) return byId.summary.targetId
        throw new Error(`无效的目标选项：${token}`)
      }),
    ),
  ]
}
