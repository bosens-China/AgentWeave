import { useCallback, useEffect, useState } from 'react'
import { Alert, App, Button, Tooltip } from 'antd'
import type { ResourceKind, Scan, Scope, Selection } from '@agentweave/protocol'
import { errorMessage, request } from '../../lib/api'
import {
  kindOptions,
  resourceKinds,
  useConfirmDiscard,
} from '../../lib/resource-kinds'
import { isInRepository, suggestedLocalSelections } from './import-selection'
import { ImportBrowser } from './import-browser'
import { useLocalScan } from './use-local-scan'

const emptyScan: Scan = {
  targets: [],
  candidates: [],
  warnings: [],
  issues: [],
  localChanges: { removed: [] },
}

export function LocalCheckPage({
  initialized,
  onChanged,
  onRestore,
  onDirtyChange,
  onRegisterRefresh,
  onLoadingChange,
}: {
  initialized: boolean
  onChanged: () => void | Promise<void>
  onRestore: (scope: Scope, refresh: () => void) => void
  onDirtyChange: (dirty: boolean) => void
  onRegisterRefresh?: (fn: (() => void) | null) => void
  onLoadingChange?: (loading: boolean) => void
}) {
  const { message } = App.useApp()
  const confirmDiscard = useConfirmDiscard()
  const [manualSelection, setManualSelection] = useState<Selection[] | null>(
    null,
  )
  const [selectedKind, setSelectedKind] = useState<ResourceKind | null>(null)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const { scan, error, loading, refresh, setScan } = useLocalScan(
    dirty || saving,
  )
  const candidates = scan?.candidates ?? []
  const defaultKind =
    kindOptions.find(
      ({ value }) =>
        candidates.some(({ resource }) => resource.kind === value) ||
        scan?.issues.some(({ kind }) => kind === value) ||
        scan?.localChanges.removed.some(({ kind }) => kind === value),
    )?.value ?? 'skill'
  const activeKind = selectedKind ?? defaultKind
  const selectableIds = new Set(
    candidates.filter((item) => !isInRepository(item)).map(({ id }) => id),
  )
  const chosen = (
    manualSelection ?? suggestedLocalSelections(candidates)
  ).filter(({ id }) => selectableIds.has(id))

  const editState = useCallback(
    (value: boolean) => {
      setDirty(value)
      onDirtyChange(value)
    },
    [onDirtyChange],
  )

  const recheck = useCallback(async () => {
    if (dirty && !(await confirmDiscard())) return
    editState(false)
    setManualSelection(null)
    refresh()
  }, [dirty, confirmDiscard, editState, refresh])

  useEffect(() => {
    onRegisterRefresh?.(() => {
      void recheck()
    })
    return () => onRegisterRefresh?.(null)
  }, [onRegisterRefresh, recheck])

  useEffect(() => {
    onLoadingChange?.(loading || saving)
    return () => onLoadingChange?.(false)
  }, [onLoadingChange, loading, saving])

  async function importItems(selections: Selection[], kind?: ResourceKind) {
    setSaving(true)
    try {
      const imported = await request('import', { selections })
      if (selections.length) {
        const label = kind ? ` ${resourceKinds[kind].label}` : '资源'
        message.success(`已导入 ${imported.length} 项${label}`)
      }
      if (kind) {
        const importedIds = new Set(selections.map(({ id }) => id))
        setManualSelection((previous) =>
          previous ? previous.filter(({ id }) => !importedIds.has(id)) : null,
        )
      } else {
        setManualSelection(null)
      }
      refresh()
      await onChanged()
    } catch (issue) {
      message.error(errorMessage(issue))
    } finally {
      setSaving(false)
    }
  }

  const busy = loading || saving
  return (
    <div className="flex flex-col h-full min-h-0">
      {!initialized && (
        <div className="flex items-center justify-between gap-3 mb-3 px-4 py-2.5 rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)]">
          <span className="text-xs text-[var(--aw-text-muted)]">
            首次使用可先勾选导入本机已有资源，或跳过直接进入空仓库
          </span>
          <Tooltip title="跳过首次导入，先进入空仓库，稍后可随时回来导入">
            <Button
              disabled={busy || dirty || !!error}
              onClick={() => importItems([])}
            >
              暂不导入
            </Button>
          </Tooltip>
        </div>
      )}
      {error ? (
        <Alert type="error" showIcon title="本机检查失败" description={error} />
      ) : (
        <ImportBrowser
          scan={scan ?? emptyScan}
          loading={loading}
          kind={activeKind}
          onKindChange={setSelectedKind}
          importing={saving}
          chosen={chosen}
          setChosen={setManualSelection}
          onImport={(kind, selections) => importItems(selections, kind)}
          onScan={setScan}
          onDirtyChange={editState}
          onRestore={(scope) => {
            if (dirty) {
              message.info('请先保存修改或关闭原文件预览')
              return
            }
            onRestore(scope, () => refresh(false))
          }}
        />
      )}
    </div>
  )
}
