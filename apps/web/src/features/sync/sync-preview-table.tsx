import { Button, Table, Tag } from 'antd'
import type { SyncChange, SyncNotice, SyncPlan } from '@agentweave/protocol'
import { KindTag } from '../../components/shared'
import { actionNames } from './sync-shared'
import { ChangeFlags, RiskTag } from './sync-plan-details'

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

const management = {
  builtin: '平台内置，保留',
  account: '账号管理，保留',
  'unverified-bundle': '随附清单无法核实，保留',
} as const
const retained = {
  'local-differs': '本地副本不同，保留',
  shared: '其他平台仍在使用，保留',
  'plugin-conflict': '与插件冲突，保留',
} as const
const methods = {
  package: '整包交付',
  components: '独立分发组件',
  protected: '保留原安装',
} as const
const results = {
  package: '随包提供',
  write: '写入',
  reuse: '复用已有',
  conflict: '冲突，保留现状',
  skip: '跳过',
} as const

function noticeText(notice: SyncNotice) {
  if (notice.reason === 'protected') return management[notice.management]
  return notice.reason === 'pluginConflict'
    ? `与插件 ${notice.plugins.join('、')} 版本不同，保留现状`
    : `由插件 ${notice.plugins.join('、')} 提供，跳过独立分发`
}

function Resource({ change }: { change: SyncChange }) {
  return (
    <div className="wrap-anywhere">
      <span className="font-medium">{change.name}</span>{' '}
      <KindTag kind={change.kind} />
      <div className="text-muted text-xs mt-0.5 font-mono">{change.path}</div>
      {change.detail === 'unregister' && (
        <div className="text-xs text-muted">仅取消加载，不删除本地文件</div>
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
      const action =
        change.detail === 'unregister'
          ? '取消注册'
          : actionNames[change.action].name
      add(
        action,
        <Resource change={change} />,
        actionNames[change.action].color,
      )
    }
    for (const notice of plan.notices ?? []) {
      add(
        '保留',
        <div className="wrap-anywhere">
          <span className="font-medium">{notice.name}</span>{' '}
          <KindTag kind={notice.kind} /> <RiskTag risk={notice.localRisk} />
          <div className="text-xs text-muted">
            {noticeText(notice)}
            {notice.retained ? ` · ${retained[notice.retained]}` : ''}
            {notice.affectedTargets?.length
              ? ` · 影响 ${notice.affectedTargets.map(nameOf).join('、')}`
              : ''}
          </div>
          {notice.path && (
            <div className="text-xs text-muted font-mono">{notice.path}</div>
          )}
        </div>,
      )
    }
    for (const delivery of plan.deliveries ?? []) {
      add(
        '插件',
        <div className="wrap-anywhere">
          <strong>{delivery.name}</strong> · {methods[delivery.method]}
        </div>,
        'cyan',
      )
      for (const item of delivery.items)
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
    for (const warning of plan.warnings) add('注意', warning, 'orange')
    if (plan.affectedTargets.length > 1)
      add(
        '共享配置',
        `同时影响：${plan.affectedTargets.map(nameOf).join('、')}`,
        'blue',
      )
    if (!plan.changes.length && plan.tracking)
      add('记录', '应用后将记录组件来源')
    if (
      !plan.changes.length &&
      !plan.tracking &&
      !(
        plan.notices?.length ||
        plan.deliveries?.length ||
        plan.warnings.length ||
        plan.affectedTargets.length > 1
      )
    )
      add('无需写入', '没有文件变更')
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
