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
} {
  const repoComp = candidate.repositoryComparison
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

  if (repoComp?.versionRelation === 'local-newer') {
    const verPair = localVer && repoVer ? ` (${localVer} > ${repoVer})` : ''
    return {
      badge: { label: `本地较新${verPair}`, color: 'blue' },
      detail: `本地版本高于中央仓库${verPair}。${envVerText}${diffFieldText}如需采用本地版本，请点击「审阅」确认后手动覆盖中央仓库。`,
    }
  }
  if (repoComp?.versionRelation === 'repo-newer') {
    const verPair = localVer && repoVer ? ` (${repoVer} > ${localVer})` : ''
    return {
      badge: { label: `仓库较新${verPair}`, color: 'default' },
      detail: `中央仓库版本更新${verPair}，不建议用本地旧版覆盖仓库。${envVerText}${diffFieldText}建议前往对应平台页从中央仓库同步覆盖本地。`,
    }
  }
  if (repoComp?.versionRelation === 'same' && localVer) {
    return {
      badge: { label: `同版本内容不同`, color: 'default' },
      detail: `本地与中央仓库同为 ${localVer}，但具体内容存在差异。${envVerText}${diffFieldText}请点击「审阅」确认后再决定是否覆盖中央仓库。`,
    }
  }
  return {
    ...(differences.length > 0 && {
      badge: {
        label:
          differences.length === 1
            ? `${differences[0]}不同`
            : `${differences.slice(0, 2).join('、')}不同`,
        color: 'default',
      },
    }),
    detail: `中央仓库已有同名资源但内容不同。${envVerText}${diffFieldText}已禁止直接勾选，请点击「审阅」核对后再决定是否覆盖中央仓库。`,
  }
}
