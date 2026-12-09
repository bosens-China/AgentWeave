import { useState } from 'react'
import { Alert, App, Button, Checkbox, Input, Modal, Select } from 'antd'
import type { BundlePlan, BundleRequest, Target } from '@agentweave/protocol'
import { Warnings } from '../../components/shared'
import { errorMessage, request } from '../../lib/api'
import { PlanChanges, PluginDeliveries } from '../sync/plan-changes'
import { PlanRisks, PlanNotices } from '../sync/dialog/sync-plan-details'

export function BundleDialog({
  targets,
  onClose,
}: {
  targets: Target[]
  onClose: () => void
}) {
  const { message } = App.useApp()
  const [options, setOptions] = useState<BundleRequest>({
    from: '',
    targetId: targets[0]?.id ?? '',
  })
  const [plan, setPlan] = useState<BundlePlan | null>(null)
  const [choices, setChoices] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  function change(patch: Partial<BundleRequest>) {
    const switched = patch.from !== undefined || patch.targetId !== undefined
    if (switched) setChoices([])
    setOptions({
      ...options,
      ...(switched && {
        preferComponents: [],
        cleanShared: false,
        cleanDuplicates: false,
        overwrite: false,
      }),
      ...patch,
    })
    setPlan(null)
    setError('')
  }
  async function submit() {
    setBusy(true)
    setError('')
    try {
      if (plan) {
        await request('apply-bundle', { ...options, revision: plan.revision })
        message.success('已导入并分发 npm 包资源')
        onClose()
      } else {
        const next = await request('preview-bundle', options)
        setPlan(next)
        setChoices([
          ...new Set([
            ...(next.choices ?? []),
            ...(options.preferComponents ?? []),
          ]),
        ])
      }
    } catch (issue) {
      setPlan(null)
      setError(errorMessage(issue))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      width={820}
      title="分发 npm 包"
      onCancel={() => {
        if (!busy) onClose()
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            type="primary"
            loading={busy}
            disabled={
              !options.from.trim() ||
              !options.targetId ||
              plan?.resourceCount === 0
            }
            onClick={submit}
          >
            {plan ? '确认导入并分发' : '预览分发'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <Input
          disabled={busy}
          aria-label="本机 npm 包目录"
          placeholder="本机 npm 包目录的绝对路径"
          value={options.from}
          onChange={(e) => change({ from: e.target.value })}
        />
        <Select
          disabled={busy}
          aria-label="目标平台"
          placeholder="选择目标平台"
          value={options.targetId || undefined}
          options={targets.map((t) => ({ value: t.id, label: t.name }))}
          onChange={(targetId) => change({ targetId })}
        />
        <Checkbox
          disabled={busy}
          checked={!!options.overwrite}
          onChange={(e) => change({ overwrite: e.target.checked })}
        >
          使用包内版本覆盖中央仓库的同名资源
        </Checkbox>
        <Checkbox
          disabled={busy}
          checked={!!options.cleanShared}
          onChange={(e) => change({ cleanShared: e.target.checked })}
        >
          允许清理共享目录中的多余项
        </Checkbox>
        <Checkbox
          disabled={busy}
          checked={!!options.cleanDuplicates}
          onChange={(e) => change({ cleanDuplicates: e.target.checked })}
        >
          允许清理插件内容相同的独立副本
        </Checkbox>
        {!!choices.length && (
          <label>
            优先使用的插件组件
            <Select
              mode="multiple"
              className="w-full"
              disabled={busy}
              value={options.preferComponents ?? []}
              options={choices.map((value) => ({ value, label: value }))}
              onChange={(preferComponents) => change({ preferComponents })}
            />
          </label>
        )}
        {error && <Alert type="error" showIcon title={error} />}
        {plan && (
          <>
            <strong>
              {plan.packageName}@{plan.packageVersion} · {plan.resourceCount}{' '}
              项中央资源 · {plan.changes.length} 项目标变更
            </strong>
            <Warnings warnings={plan.warnings} />
            {plan.affectedTargets.length > 1 && (
              <Alert
                type="warning"
                showIcon
                title={'影响共享位置的平台：' + plan.affectedTargets.join('、')}
              />
            )}
            <PlanRisks plan={plan} />
            <PlanNotices notices={plan.notices} />
            <PluginDeliveries plan={plan} />
            <PlanChanges plan={plan} targetId={options.targetId} />
          </>
        )}
      </div>
    </Modal>
  )
}
