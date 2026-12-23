import { Button, Table, Tag } from 'antd'
import type { SyncChange, SyncPlan } from '@agentweave/protocol'
import { KindTag } from '../../../components/shared'
import { describeSyncAction } from '../sync-shared'
import { ChangeFlags } from './sync-plan-details'

type Preview = {
  targetId: string
  targetName: string
  plan?: SyncPlan
  error?: string
}
type Row = {
  id: string
  target: string
  action: string
  color?: string
  content: React.ReactNode
}

const methods = {
  package: '整包交付',
  components: '独立分发组件',
  protected: '保留原安装',
} as const
const results = {
  package: '随包提供',
  write: '写入',
  reuse: '复用已有',
  conflict: '冲突',
  skip: '跳过',
} as const

function isBuiltinOrRetainedWarning(warning: string): boolean {
  return (
    warning.includes('平台内置插件') ||
    warning.includes('同名内置 MCP') ||
    warning.includes('由平台维护，本次保留') ||
    warning.includes('保留已有或共享副本') ||
    warning.includes('共享 Skill 默认保留') ||
    warning.includes('保留其他平台正在读取的') ||
    warning.includes('引用并保留文件')
  )
}

function Resource({ change }: { change: SyncChange }) {
  return (
    <div className="wrap-anywhere flex flex-col gap-1">
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="font-medium">{change.name}</span>
        <KindTag kind={change.kind} />
      </div>
      <div className="text-muted text-xs font-mono">{change.path}</div>
      {change.detail === 'unregister' && (
        <div className="text-xs text-muted">仅取消加载，不删除本地文件</div>
      )}
      {change.detail === 'update-block' && (
        <div className="text-xs text-muted">
          仅更新 AgentWeave 受管块，保留区块外原有内容
        </div>
      )}
      <ChangeFlags change={change} />
    </div>
  )
}

export function SyncPreviewTable({
  previews,
  nameOf,
  onRetry,
}: {
  previews: Preview[]
  nameOf: (id: string) => string
  onRetry: () => void
}) {
  const rows: Row[] = []
  for (const preview of previews) {
    const { targetId, targetName, plan, error } = preview
    const startCount = rows.length
    const add = (action: string, content: React.ReactNode, color?: string) =>
      rows.push({
        id: `${targetId}:${rows.length}`,
        target: targetName,
        action,
        color,
        content,
      })
    if (error) {
      add(
        '预览失败',
        <div className="wrap-anywhere">
          {error}{' '}
          <Button size="small" onClick={onRetry}>
            重试
          </Button>
        </div>,
        'red',
      )
      continue
    }
    if (!plan) continue
    for (const change of plan.changes) {
      const info = describeSyncAction(change)
      add(info.name, <Resource change={change} />, info.color)
    }
    // Retained notices (`保留`) and platform built-in items are intentionally hidden
    for (const delivery of plan.deliveries ?? []) {
      if (delivery.method === 'protected') continue
      const notableItems = delivery.items.filter(
        (item) => item.result === 'skip' || item.result === 'conflict',
      )
      if (!notableItems.length) continue
      add(
        '插件',
        <div className="wrap-anywhere">
          <strong>{delivery.name}</strong> · {methods[delivery.method]}
        </div>,
        'cyan',
      )
      for (const item of notableItems)
        add(
          results[item.result],
          <div className="wrap-anywhere">
            {delivery.name} / {item.key}
            {item.reason && (
              <div className="text-xs text-muted">{item.reason}</div>
            )}
            {item.path && (
              <div className="text-xs text-muted font-mono">{item.path}</div>
            )}
          </div>,
          item.result === 'conflict' ? 'orange' : undefined,
        )
    }
    for (const warning of plan.warnings) {
      if (isBuiltinOrRetainedWarning(warning)) continue
      if (
        (plan.skillConflicts?.length ?? 0) > 0 &&
        warning.includes('散装 Skill 目录') &&
        warning.includes('同名')
      )
        continue
      add('注意', warning, 'orange')
    }
    if (plan.affectedTargets.length > 1)
      add(
        '共享配置',
        `同时影响：${plan.affectedTargets.map(nameOf).join('、')}`,
        'blue',
      )
    if (!plan.changes.length && plan.tracking)
      add('记录', '应用后将记录组件来源')
    if (rows.length === startCount) add('无需写入', '没有文件变更')
  }
  return (
    <Table<Row>
      size="small"
      rowKey="id"
      pagination={false}
      dataSource={rows}
      columns={[
        { title: '平台', dataIndex: 'target', width: 100 },
        {
          title: '操作',
          dataIndex: 'action',
          width: 100,
          render: (value: string, row) => (
            <Tag variant="filled" color={row.color} className="m-0!">
              {value}
            </Tag>
          ),
        },
        { title: '资源与说明', dataIndex: 'content' },
      ]}
    />
  )
}
