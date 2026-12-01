import type { ResourceKind, SyncPlan } from '@agentweave/protocol'
import { Table, Tabs } from 'antd'
import { resourceKinds } from '../../lib/resource-kinds'
import { syncChangeColumns } from './sync-shared'

const kindOrder: Record<ResourceKind, number> = {
  plugin: 0,
  instructions: 1,
  mcp: 2,
  skill: 3,
}

/** 按资源分类分组展示变更，提示与风险收进上方的折叠区。 */
export function PlanChanges({
  plan,
  targetId,
}: {
  plan: SyncPlan
  targetId: string
}) {
  const kinds = [...new Set(plan.changes.map((change) => change.kind))].sort(
    (a, b) => kindOrder[a] - kindOrder[b],
  )
  const panel = (kind: ResourceKind) => {
    const changes = plan.changes.filter((change) => change.kind === kind)
    return (
      <Table
        size="small"
        dataSource={changes}
        columns={syncChangeColumns}
        rowKey={(change) =>
          `${targetId}:${change.key}:${change.path}:${change.action}`
        }
        pagination={false}
      />
    )
  }
  if (!kinds.length) return null
  if (kinds.length === 1) return panel(kinds[0])
  return (
    <Tabs
      size="small"
      items={kinds.map((kind) => ({
        key: kind,
        label: `${resourceKinds[kind].label}（${plan.changes.filter((change) => change.kind === kind).length}）`,
        children: panel(kind),
      }))}
    />
  )
}

export function PluginDeliveries({ plan }: { plan: SyncPlan }) {
  return (
    <>
      {plan?.deliveries?.map((delivery) => (
        <div key={delivery.key} className="text-sm">
          <strong>{delivery.name}</strong> ·{' '}
          {
            {
              package: '整包交付',
              components: '独立分发组件',
              protected: '保留原安装',
            }[delivery.method]
          }
          <ul className="my-1 pl-4">
            {delivery.items.map((item) => (
              <li key={item.key} className="wrap-anywhere">
                {item.key} ·{' '}
                {
                  {
                    package: '随包提供',
                    write: '写入',
                    reuse: '复用已有',
                    conflict: '冲突，保留现状',
                    skip: '跳过',
                  }[item.result]
                }
                {item.path && ' · ' + item.path}
                {item.reason && ' · ' + item.reason}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  )
}
