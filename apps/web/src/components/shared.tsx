import type {
  ComparedCandidate,
  Resource,
  ResourceKind,
  Selection,
  Target,
} from '@agentweave/protocol'
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Collapse,
  List,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import { decodeFile, resourceKey } from '../lib/api'
import { resourceKinds } from '../lib/resource-kinds'

export function KindIcon({ kind }: { kind: ResourceKind }) {
  const resolved = Object.hasOwn(resourceKinds, kind) ? kind : 'plugin'
  const Icon = resourceKinds[resolved].icon
  return (
    <span
      className="grid place-items-center shrink-0 size-9 rounded-lg text-base border border-solid"
      style={{
        color: `var(--aw-kind-${resolved}-fg)`,
        background: `var(--aw-kind-${resolved}-bg)`,
        borderColor: `var(--aw-kind-${resolved}-border)`,
      }}
      aria-hidden="true"
    >
      <Icon />
    </span>
  )
}

export function KindTag({ kind }: { kind: ResourceKind }) {
  return (
    <Tag variant="filled" color={resourceKinds[kind]?.tag}>
      {resourceKinds[kind]?.label ?? kind}
    </Tag>
  )
}

export function Warnings({ warnings }: { warnings?: string[] }) {
  if (!warnings?.length) return null
  return (
    <Alert
      showIcon
      type="warning"
      title="部分资源需要处理"
      description={
        <List
          size="small"
          split={false}
          dataSource={warnings}
          renderItem={(warning) => (
            <List.Item className="px-0! py-0.5!">{warning}</List.Item>
          )}
        />
      }
    />
  )
}

const PLUGIN_FORMAT_LABELS: Record<string, string> = {
  portable: '标准格式',
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  pi: 'Pi',
}

export function CandidateSelection({
  candidates,
  targets,
  chosen,
  setChosen,
}: {
  candidates: ComparedCandidate[]
  targets: Target[]
  chosen: Selection[]
  setChosen: (value: Selection[]) => void
}) {
  const decisions = new Map(
    chosen.map((selection) => [selection.id, selection]),
  )
  const names = new Map(targets.map(({ id, name }) => [id, name]))
  const keyCounts = new Map<string, number>()
  for (const item of candidates) {
    const k = resourceKey(item.resource)
    keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1)
  }

  function toggle(candidate: ComparedCandidate, checked: boolean) {
    if (!checked) {
      setChosen(chosen.filter((selection) => selection.id !== candidate.id))
      return
    }
    // 同名冲突或同仓库多平台双胞胎版本只提交一份，支持一键切换。
    const key = resourceKey(candidate.resource)
    const siblings = candidates.filter(
      (item) => resourceKey(item.resource) === key,
    )
    const exclusive =
      siblings.length > 1 || siblings.some((item) => item.status === 'conflict')
    const keep = chosen.filter(
      (selection) =>
        !exclusive || !siblings.some(({ id }) => id === selection.id),
    )
    setChosen([
      ...keep,
      {
        id: candidate.id,
        ...(candidate.status === 'conflict' && { replace: true }),
      },
    ])
  }

  if (!candidates.length)
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description="没有发现新的或有变更的资源"
      />
    )
  return (
    <div className="selection-list">
      {candidates.map((candidate) => {
        const formatLabel =
          candidate.resource.kind === 'plugin' && candidate.resource.format
            ? (PLUGIN_FORMAT_LABELS[candidate.resource.format] ??
              candidate.resource.format)
            : undefined
        const isTwin = (keyCounts.get(resourceKey(candidate.resource)) ?? 0) > 1
        return (
          <div className="candidate-entry" key={candidate.id}>
            <Checkbox
              className="selection-row w-full"
              checked={decisions.has(candidate.id)}
              onChange={(event) => toggle(candidate, event.target.checked)}
            >
              <span className="flex items-center gap-3">
                <KindIcon kind={candidate.resource.kind} />
                <span className="flex-1 min-w-0">
                  <span className="inline-flex items-center gap-1.5 flex-wrap">
                    <strong className="break-all">
                      {candidate.resource.name}
                    </strong>
                    {formatLabel && (
                      <Tag
                        variant="filled"
                        color={
                          candidate.resource.format === 'portable'
                            ? 'blue'
                            : 'default'
                        }
                        className="m-0! text-xs"
                      >
                        {formatLabel}
                      </Tag>
                    )}
                    {isTwin && (
                      <Tag
                        variant="filled"
                        color="cyan"
                        className="m-0! text-xs"
                      >
                        多平台版本 · 可切换
                      </Tag>
                    )}
                  </span>
                  <span className="block text-muted text-sm">
                    {names.get(candidate.targetId) ?? candidate.targetId}
                    {candidate.resource.sourcePath
                      ? ` · ${candidate.resource.sourcePath}`
                      : ''}
                  </span>
                </span>
                {candidate.resource.kind === 'plugin' &&
                  Boolean(candidate.resource.unsupported?.length) && (
                    <Tooltip
                      title={`包含 ${candidate.resource.unsupported!.join('、')} 等平台扩展：允许正常导入，分发到不支持该能力的平台时会自动跳过并提示。`}
                    >
                      <Tag variant="filled" color="purple" className="m-0!">
                        含 {candidate.resource.unsupported!.join(' / ')}
                      </Tag>
                    </Tooltip>
                  )}
                {candidate.conflictWithRepository ? (
                  candidate.repositoryComparison?.pluginDifference
                    ?.nonCoreOnly ? (
                    <Tooltip
                      title={`核心 Skills 与 MCP 一致，仅 ${candidate.repositoryComparison.pluginDifference.areas.join('、')} 存在差异，可直接导入覆盖。`}
                    >
                      <Tag variant="filled" color="cyan" className="m-0!">
                        仅{' '}
                        {candidate.repositoryComparison.pluginDifference.areas.join(
                          ' / ',
                        )}{' '}
                        差异 · 可覆盖
                      </Tag>
                    </Tooltip>
                  ) : (
                    <Tag color="orange" className="m-0!">
                      {candidate.repositoryComparison?.versionRelation ===
                        'local-newer' &&
                      candidate.version &&
                      candidate.repositoryComparison.version
                        ? `覆盖仓库 (${candidate.version} > ${candidate.repositoryComparison.version})`
                        : candidate.repositoryComparison?.versionRelation ===
                              'repo-newer' &&
                            candidate.version &&
                            candidate.repositoryComparison.version
                          ? `覆盖仓库 (仓库 ${candidate.repositoryComparison.version})`
                          : '覆盖中央仓库'}
                    </Tag>
                  )
                ) : (
                  candidate.status === 'conflict' && (
                    <Tag color="orange" className="m-0!">
                      选择保留此版本
                    </Tag>
                  )
                )}
                {candidate.status === 'same' && (
                  <Tag color="green">合并来源</Tag>
                )}
              </span>
            </Checkbox>
            {candidate.status === 'conflict' && (
              <CandidateContent resource={candidate.resource} />
            )}
          </div>
        )
      })}
    </div>
  )
}

function CandidateContent({ resource }: { resource: Resource }) {
  const files = resource.filePaths ?? Object.keys(resource.files ?? {})
  const manifest = files.find((file) => /(^|\/)plugin\.json$/.test(file))
  const mainFile = files.includes('SKILL.md') ? 'SKILL.md' : manifest
  const content =
    resource.text ??
    (resource.config && JSON.stringify(resource.config, null, 2)) ??
    (mainFile &&
      resource.files?.[mainFile] !== undefined &&
      decodeFile(resource.files[mainFile])) ??
    files.join('\n')

  return (
    <Collapse
      ghost
      size="small"
      className="candidate-content"
      items={[
        {
          key: 'content',
          label: `查看${mainFile ? ` ${mainFile}` : '内容'}`,
          children: (
            <Typography.Paragraph className="m-0! max-h-44 overflow-auto whitespace-pre-wrap font-mono text-xs wrap-anywhere">
              {content || '没有可显示的文本内容'}
            </Typography.Paragraph>
          ),
        },
      ]}
    />
  )
}

export function PageFailure({
  title = '无法读取工作区',
  error,
  onRetry,
}: {
  title?: string
  error: string
  onRetry: () => void | Promise<void>
}) {
  return (
    <Alert
      showIcon
      type="error"
      title={title}
      description={error}
      action={<Button onClick={onRetry}>重试</Button>}
    />
  )
}
