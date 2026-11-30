import { Tag, Tooltip } from 'antd'
import { CheckCircleOutlined } from '@ant-design/icons'
import type { ComparedCandidate } from '@agentweave/protocol'
import { candidateLabels, isInRepository } from './import-selection'

const mcpFieldLabels: Record<string, string> = {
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

export function CandidateStatusTags({
  candidate,
  label,
  names,
}: {
  candidate: ComparedCandidate
  label?: ReturnType<typeof candidateLabels>
  names: Map<string, string>
}) {
  const resolved = label ?? {
    inRepository: isInRepository(candidate),
    conflict: false,
    duplicate: false,
    reference: undefined,
  }
  const { inRepository, conflict, duplicate, reference } = resolved
  const comparison = candidate.mcpComparison
  const referenceFields = reference?.mcpComparison?.fields
  const fields = candidate.conflictWithRepository
    ? comparison?.repositoryDifferences
    : comparison &&
      referenceFields &&
      [
        ...new Set([
          ...Object.keys(comparison.fields),
          ...Object.keys(referenceFields),
        ]),
      ].filter((field) => comparison.fields[field] !== referenceFields[field])
  const differences = [
    ...new Set(
      (fields ?? []).map((field) =>
        Object.hasOwn(mcpFieldLabels, field) ? mcpFieldLabels[field] : field,
      ),
    ),
  ]
  const source =
    reference && (names.get(reference.targetId) ?? reference.targetId)
  const differenceText = differences.length
    ? `差异字段：${differences.join('、')}。`
    : ''
  const summary = candidate.conflictWithRepository
    ? '与仓库有差异'
    : candidate.componentConflict?.length
      ? '存在多版本'
      : candidate.resource.kind === 'mcp'
        ? differences.length === 1
          ? `${differences[0]}不同`
          : '配置不同'
        : '存在多版本'
  const reason = candidate.conflictWithRepository
    ? `中央仓库已有同名资源，但内容不同。${differenceText}勾选并导入将覆盖中央仓库版本。`
    : candidate.componentConflict?.length
      ? `同时检测到与 ${candidate.componentConflict.join('、')} 内容不同的同名组件。勾选即可保留此版本导入中央仓库。`
      : `与${source ? ` ${source} 的` : '对照'}版本不同。${differenceText}勾选即可改用此版本导入。`

  return (
    <div className="flex flex-wrap gap-1">
      {inRepository && (
        <Tooltip
          trigger={['hover', 'focus']}
          title="中央仓库已有相同版本，无需重复导入"
        >
          <Tag
            icon={<CheckCircleOutlined />}
            color="success"
            variant="filled"
            tabIndex={0}
          >
            已在仓库
          </Tag>
        </Tooltip>
      )}
      {candidate.localChange && (
        <Tooltip
          trigger={['hover', 'focus']}
          title={
            candidate.localChange === 'added'
              ? '较上次本机检查新增的资源'
              : '较上次本机检查本地内容有变化'
          }
        >
          <Tag
            variant="filled"
            color={candidate.localChange === 'added' ? 'blue' : 'cyan'}
            tabIndex={0}
          >
            {candidate.localChange === 'added' ? '新增' : '修改'}
          </Tag>
        </Tooltip>
      )}
      {candidate.builtin && (
        <Tooltip
          trigger={['hover', 'focus']}
          title="平台自带的内置资源，默认不自动勾选，可按需手动导入"
        >
          <Tag color="blue" tabIndex={0}>
            内置
          </Tag>
        </Tooltip>
      )}
      {conflict && (
        <Tooltip trigger={['hover', 'focus']} title={reason}>
          <Tag
            variant="filled"
            color={candidate.conflictWithRepository ? 'orange' : 'gold'}
            tabIndex={0}
          >
            {summary}
          </Tag>
        </Tooltip>
      )}
      {duplicate && (
        <Tooltip
          trigger={['hover', 'focus']}
          title={
            source
              ? `与 ${source} 的版本内容一致，无需重复勾选。`
              : '内容相同，无需重复勾选。'
          }
        >
          <Tag color="cyan" tabIndex={0}>
            同内容重复
          </Tag>
        </Tooltip>
      )}
    </div>
  )
}
