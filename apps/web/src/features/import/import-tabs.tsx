import { Button, Tabs, Tooltip } from 'antd'
import { CloudDownloadOutlined } from '@ant-design/icons'
import type { ResourceKind, Selection } from '@agentweave/protocol'
import { centralKindOptions } from '../../lib/resource-kinds'

export function ImportTabs({
  kind,
  kindChosen,
  kindLabel,
  totalCounts,
  importing,
  loading,
  saving,
  dirty,
  busy,
  onImport,
  onSwitchKind,
}: {
  kind: ResourceKind
  kindChosen: Selection[]
  kindLabel: string
  totalCounts: Map<ResourceKind, number>
  importing: boolean
  loading: boolean
  saving: boolean
  dirty: boolean
  busy: boolean
  onImport: (kind: ResourceKind, selections: Selection[]) => void
  onSwitchKind: (kind: ResourceKind) => void
}) {
  return (
    <Tabs
      activeKey={kind}
      className="shrink-0"
      onChange={(key) => {
        const option = centralKindOptions.find(({ value }) => value === key)
        if (option) onSwitchKind(option.value)
      }}
      tabBarExtraContent={
        <Tooltip title={dirty ? '请先保存或放弃原文件修改后再导入' : undefined}>
          <span>
            <Button
              type="primary"
              icon={<CloudDownloadOutlined />}
              loading={importing}
              disabled={!kindChosen.length || loading || saving || dirty}
              onClick={() => onImport(kind, kindChosen)}
            >
              导入 {kindLabel}
              {kindChosen.length ? `（${kindChosen.length}）` : ''}
            </Button>
          </span>
        </Tooltip>
      }
      items={centralKindOptions.map(({ value, label }) => ({
        key: value,
        label: (
          <span className="inline-flex items-center gap-2">
            {label}
            <span className="text-xs text-muted">
              {totalCounts.get(value) ?? 0}
            </span>
          </span>
        ),
        disabled: value !== kind && busy,
      }))}
    />
  )
}
