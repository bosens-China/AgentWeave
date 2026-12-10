import { Tag, Tooltip } from 'antd'
import { CheckCircleOutlined } from '@ant-design/icons'
import type { ComparedCandidate } from '@agentweave/protocol'
import { candidateLabels, isInRepository } from '../selection/import-selection'
import {
  describeRepositoryConflict,
  mcpFieldLabels,
} from '../repository-conflict'

export function CandidateStatusTags({
  candidate,
  label,
  names,
  versionHint,
  isChild = false,
}: {
  candidate: ComparedCandidate
  label?: ReturnType<typeof candidateLabels>
  names: Map<string, string>
  versionHint?: 'newer' | 'older'
  isChild?: boolean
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

  const repoConflictInfo = candidate.conflictWithRepository
    ? describeRepositoryConflict(candidate)
    : null

  const summary = candidate.conflictWithRepository
    ? '与仓库有差异'
    : candidate.componentConflict?.length
      ? '存在多版本'
      : candidate.resource.kind === 'mcp'
        ? differences.length === 1
          ? `${differences[0]}不同`
          : '配置不同'
        : '存在多版本'
  const reason = repoConflictInfo
    ? repoConflictInfo.detail
    : candidate.componentConflict?.length
      ? `同时检测到与 ${candidate.componentConflict.join('、')} 内容不同的同名组件。勾选即可保留此版本导入中央仓库。`
      : `与${source ? ` ${source} 的` : '对照'}版本不同。${differenceText}勾选即可选用此平台版本导入。`

  const bundled = !!candidate.bundledBy?.length
  const hasAlternatives = !conflict && !!candidate.componentAlternatives?.length
  const showNonRepoConflict =
    conflict && !candidate.conflictWithRepository && !isChild
  const showDefaultReady =
    !inRepository &&
    !candidate.localChange &&
    !candidate.conflictWithRepository &&
    !showNonRepoConflict &&
    !bundled &&
    !hasAlternatives &&
    !duplicate &&
    !versionHint

  return (
    <div className="flex flex-wrap gap-1">
      {showDefaultReady && (
        <Tag variant="filled" color="default">
          可导入
        </Tag>
      )}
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
      {versionHint === 'newer' && !inRepository && (
        <Tooltip
          trigger={['hover', 'focus']}
          title="在同名多版本中该平台版本更新，推荐优先选用"
        >
          <Tag variant="filled" color="blue" tabIndex={0}>
            较新版本
          </Tag>
        </Tooltip>
      )}
      {versionHint === 'older' && !inRepository && (
        <Tooltip
          trigger={['hover', 'focus']}
          title="在同名多版本中该平台版本较旧"
        >
          <Tag variant="filled" color="default" tabIndex={0}>
            较旧版本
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
      {bundled && !inRepository && (
        <Tooltip
          trigger={['hover', 'focus']}
          title="包含在已发现的插件中，默认随插件一起导入，不单独勾选"
        >
          <Tag variant="filled" color="purple" tabIndex={0}>
            插件内资源
          </Tag>
        </Tooltip>
      )}
      {candidate.conflictWithRepository && repoConflictInfo && (
        <>
          <Tooltip trigger={['hover', 'focus']} title={repoConflictInfo.detail}>
            <Tag
              variant="filled"
              color={repoConflictInfo.nonCoreOnly ? 'cyan' : 'orange'}
              tabIndex={0}
            >
              {repoConflictInfo.nonCoreOnly
                ? '非核心差异（可导入）'
                : '与仓库有差异'}
            </Tag>
          </Tooltip>
          {repoConflictInfo.badge && (
            <Tooltip
              trigger={['hover', 'focus']}
              title={repoConflictInfo.detail}
            >
              <Tag
                variant="filled"
                color={repoConflictInfo.badge.color}
                tabIndex={0}
              >
                {repoConflictInfo.badge.label}
              </Tag>
            </Tooltip>
          )}
        </>
      )}
      {candidate.resource.kind === 'plugin' &&
        Boolean(candidate.resource.unsupported?.length) &&
        !inRepository && (
          <Tooltip
            trigger={['hover', 'focus']}
            title={`包含 ${candidate.resource.unsupported!.join('、')} 等平台扩展：允许正常导入中央仓库，分发到不支持该能力的平台时会自动跳过并提示。`}
          >
            <Tag variant="filled" color="purple" tabIndex={0}>
              含 {candidate.resource.unsupported!.join(' / ')}
            </Tag>
          </Tooltip>
        )}
      {showNonRepoConflict && (
        <Tooltip trigger={['hover', 'focus']} title={reason}>
          <Tag variant="filled" color="gold" tabIndex={0}>
            {summary}
          </Tag>
        </Tooltip>
      )}
      {hasAlternatives && !inRepository && (
        <Tooltip
          trigger={['hover', 'focus']}
          title="检测到多个候选来源，默认不自动勾选，请手动确认需要导入的版本"
        >
          <Tag variant="filled" color="gold" tabIndex={0}>
            存在多候选
          </Tag>
        </Tooltip>
      )}
      {duplicate && !bundled && !isChild && (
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
