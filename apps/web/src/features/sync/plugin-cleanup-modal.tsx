import { useState } from 'react'
import type { PluginCleanupResult } from '@agentweave/protocol'
import { Alert, App, Button, Modal, Tag } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import { OperationProgressList } from '../../components/operation-progress'
import { appendProgressStep, type ProgressStepItem } from '../../lib/progress'
import { errorMessage, request } from '../../lib/api'

const REASON_LABEL: Record<string, string> = {
  'pi-old-package': 'Pi 旧版本摘要目录',
  'pending-record': '历史待清理残留',
  'stale-temp': '安装临时目录残留',
  'occupied-empty-dir': '旧版残留空目录',
}

export function PluginCleanupModal({
  open,
  preview,
  onClose,
  onCleaned,
}: {
  open: boolean
  preview: PluginCleanupResult | null
  onClose: () => void
  onCleaned: () => Promise<void>
}) {
  const { message } = App.useApp()
  const [applying, setApplying] = useState(false)
  const [progressSteps, setProgressSteps] = useState<ProgressStepItem[]>([])
  const [result, setResult] = useState<PluginCleanupResult | null>(null)
  const items = result?.items ?? preview?.items ?? []
  const warnings = result?.warnings ?? preview?.warnings ?? []

  async function handleApply() {
    setApplying(true)
    setProgressSteps([])
    try {
      const applied = await request(
        'apply-plugin-cleanup',
        { dryRun: false },
        {
          onProgress: (event) => {
            setProgressSteps((prev) => appendProgressStep(prev, event))
          },
        },
      )
      setResult(applied)
      if (applied.busyCount > 0) {
        message.warning(
          `已清理 ${applied.cleanedCount} 项，仍有 ${applied.busyCount} 项被占用`,
        )
      } else {
        message.success(`已清理 ${applied.cleanedCount} 项插件残留`)
      }
      await onCleaned()
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setApplying(false)
    }
  }

  function handleClose() {
    setResult(null)
    setProgressSteps([])
    onClose()
  }

  return (
    <Modal
      open={open}
      title="清理已核实的插件残留"
      onCancel={handleClose}
      footer={
        result ? (
          <Button type="primary" onClick={handleClose}>
            完成
          </Button>
        ) : (
          <div className="flex justify-end gap-2">
            <Button onClick={handleClose}>取消</Button>
            <Button
              type="primary"
              danger
              icon={<DeleteOutlined />}
              loading={applying}
              disabled={!items.length}
              onClick={() => void handleApply()}
            >
              确认清理（{items.length} 项）
            </Button>
          </div>
        )
      }
    >
      <div className="flex flex-col gap-3">
        <Alert
          type="info"
          showIcon
          title="仅删除已核实归属且未被当前入口引用的旧副本或临时目录，不会影响当前生效的插件和中央仓库源码。"
        />
        {warnings.map((warning) => (
          <Alert key={warning} type="warning" showIcon title={warning} />
        ))}
        {progressSteps.length > 0 && (
          <OperationProgressList steps={progressSteps} title="清理进度" />
        )}
        <div className="flex flex-col gap-2 max-h-72 overflow-y-auto">
          {items.map((item) => (
            <div
              key={item.id}
              className="rounded-md border border-[var(--aw-border)] p-2.5 text-xs flex flex-col gap-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--aw-text)]">
                  {item.targetName} · {item.pluginName}
                </span>
                {item.status === 'cleaned' ? (
                  <Tag color="green" className="m-0!">
                    已清理
                  </Tag>
                ) : item.status === 'busy' ? (
                  <Tag color="orange" className="m-0!">
                    仍被占用
                  </Tag>
                ) : item.status === 'skipped' ? (
                  <Tag color="default" className="m-0!">
                    已跳过
                  </Tag>
                ) : (
                  <Tag color="blue" className="m-0!">
                    {REASON_LABEL[item.reason] ?? item.reason}
                  </Tag>
                )}
              </div>
              <div className="font-mono text-[11px] text-[var(--aw-text-muted)] break-all">
                {item.path}
              </div>
              {item.message && (
                <div className="text-[11px] text-[var(--aw-warning)]">
                  {item.message}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </Modal>
  )
}
