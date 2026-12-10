import type { ComparedCandidate } from '@agentweave/protocol'

export const mcpFieldLabels: Record<string, string> = {
  command: '启动命令',
  args: '启动参数',
  env: '环境变量',
  envVars: '环境变量',
  url: '服务地址',
  type: '连接方式',
  headers: '请求头',
  envHeaders: '请求头',
  bearerTokenEnvVar: '认证方式',
  enabled: '启用状态',
  options: '平台专用设置',
}

function formatVer(version?: string) {
  if (!version) return ''
  return /^[vV]/u.test(version) ? version : `v${version}`
}

export function describeRepositoryConflict(candidate: ComparedCandidate): {
  badge?: { label: string; color: string }
  detail: string
  nonCoreOnly?: boolean
} {
  const repoComp = candidate.repositoryComparison
  const pluginDiff = repoComp?.pluginDifference
  const differences = [
    ...new Set(
      (candidate.mcpComparison?.repositoryDifferences ?? []).map((field) =>
        Object.hasOwn(mcpFieldLabels, field) ? mcpFieldLabels[field] : field,
      ),
    ),
  ]
  const diffFieldText = differences.length
    ? `差异字段：${differences.join('、')}。`
    : ''

  const envVerDiffs = repoComp?.envVersionDifferences ?? []
  const envVerText = envVerDiffs.length
    ? envVerDiffs
        .map(
          (d) =>
            `${d.key}（本地 ${d.local ?? '空'} vs 仓库 ${d.repository ?? '空'}）`,
        )
        .join('；') + '。'
    : ''

  const localVer = formatVer(candidate.version)
  const repoVer = formatVer(repoComp?.version)

  if (pluginDiff?.nonCoreOnly) {
    const areaText = pluginDiff.areas.join('、')
    const startsAscii = /^[A-Za-z0-9]/.test(areaText)
    const endsAscii = /[A-Za-z0-9]$/.test(areaText)
    const badgeLabel = `仅${startsAscii ? ' ' : ''}${areaText}${endsAscii ? ' ' : ''}差异`
    return {
      nonCoreOnly: true,
      badge: { label: badgeLabel, color: 'cyan' },
      detail: `核心 Skills 与 MCP 一致，仅${startsAscii ? ' ' : ''}${areaText}${endsAscii ? ' ' : ''}等非核心扩展存在差异。允许直接导入覆盖中央仓库（分发到不支持该能力的平台时会自动跳过并提示）。`,
    }
  }

  const pluginAreaText = pluginDiff?.areas.length
    ? `差异范围：${pluginDiff.areas.join('、')}。`
    : ''

  if (repoComp?.versionRelation === 'local-newer') {
    const verPair = localVer && repoVer ? ` (${localVer} > ${repoVer})` : ''
    return {
      badge: { label: `本地较新${verPair}`, color: 'blue' },
      detail: `本地版本高于中央仓库${verPair}。${pluginAreaText}${envVerText}${diffFieldText}如需采用本地版本，可直接勾选导入或在「原文件」中确认覆盖。`,
    }
  }
  if (repoComp?.versionRelation === 'repo-newer') {
    const verPair = localVer && repoVer ? ` (${repoVer} > ${localVer})` : ''
    return {
      badge: { label: `仓库较新${verPair}`, color: 'default' },
      detail: `中央仓库版本更新${verPair}，不建议用本地旧版覆盖仓库。${pluginAreaText}${envVerText}${diffFieldText}建议前往对应平台页从中央仓库同步覆盖本地。`,
    }
  }
  if (repoComp?.versionRelation === 'same' && localVer) {
    return {
      badge: { label: `同版本内容不同`, color: 'default' },
      detail: `本地与中央仓库同为 ${localVer}，但具体内容存在差异。${pluginAreaText}${envVerText}${diffFieldText}可点击「原文件」确认后再决定是否覆盖中央仓库。`,
    }
  }
  return {
    ...(differences.length > 0
      ? {
          badge: {
            label:
              differences.length === 1
                ? `${differences[0]}不同`
                : `${differences.slice(0, 2).join('、')}不同`,
            color: 'default',
          },
        }
      : pluginDiff?.areas.length
        ? {
            badge: {
              label: `${pluginDiff.areas.slice(0, 2).join('、')}有变更`,
              color: 'default',
            },
          }
        : {}),
    detail: `中央仓库已有同名资源但内容不同。${pluginAreaText}${envVerText}${diffFieldText}请核对后再决定是否覆盖中央仓库。`,
  }
}
