import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, App, Button, Empty, Skeleton, Tag } from 'antd'
import {
  CheckCircleOutlined,
  DeleteOutlined,
  ExclamationCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons'
import type {
  CleanInstructionBlockTarget,
  CleanInstructionFilePreview,
  TargetInstructionFileSnapshot,
} from '@agentweave/protocol'
import { errorMessage, request } from '../../lib/api'
import { useAppContext } from '../../lib/app-context'
import { InstructionDiffModal } from './instruction-diff-modal'
import { fileBasename } from './instruction-paths'
import { PlatformInstructionBlocksCard } from './platform-instruction-blocks'
import { PlatformInstructionViewer } from './platform-instruction-viewer'

export function PlatformInstructionsPage() {
  const { message } = App.useApp()
  const { data } = useAppContext()

  const [files, setFiles] = useState<TargetInstructionFileSnapshot[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [scrollToLine, setScrollToLine] = useState<{
    fileKey: string
    line: number
    seq: number
  } | null>(null)

  const [previewingKey, setPreviewingKey] = useState<string | null>(null)
  const [pendingItems, setPendingItems] = useState<
    CleanInstructionBlockTarget[]
  >([])
  const [previews, setPreviews] = useState<CleanInstructionFilePreview[]>([])
  const [applying, setApplying] = useState(false)

  const requestIdRef = useRef(0)

  const scanFiles = useCallback(async () => {
    const reqId = ++requestIdRef.current
    setRefreshing(true)
    setLoadError(null)
    try {
      const result = await request('inspect-target-instructions', {})
      if (reqId !== requestIdRef.current) return
      setFiles(result.files)
    } catch (error) {
      if (reqId !== requestIdRef.current) return
      setLoadError(errorMessage(error))
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const reqId = ++requestIdRef.current
    request('inspect-target-instructions', {})
      .then((result) => {
        if (cancelled || reqId !== requestIdRef.current) return
        setFiles(result.files)
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (cancelled || reqId !== requestIdRef.current) return
        setLoadError(errorMessage(error))
      })
      .finally(() => {
        if (cancelled || reqId !== requestIdRef.current) return
        setLoading(false)
        setRefreshing(false)
      })
    return () => {
      cancelled = true
    }
  }, [data?.targets])

  const allPluginBlocks = useMemo(
    () =>
      files.flatMap((file) =>
        file.pluginBlocks.map((block) => ({
          file,
          block,
        })),
      ),
    [files],
  )

  const orphanItems = useMemo<CleanInstructionBlockTarget[]>(
    () =>
      allPluginBlocks
        .filter(({ block }) => block.status === 'orphaned')
        .map(({ file, block }) => ({
          targetId: file.targetId,
          path: file.path,
          blockId: block.blockId,
        })),
    [allPluginBlocks],
  )

  const activePendingPluginNames = useMemo(() => {
    if (!pendingItems.length) return []
    const pendingSet = new Set(
      pendingItems.map(
        (item) => `${item.targetId}\0${item.path}\0${item.blockId}`,
      ),
    )
    const names = new Set<string>()
    for (const { file, block } of allPluginBlocks) {
      if (
        block.status === 'installed' &&
        pendingSet.has(`${file.targetId}\0${file.path}\0${block.blockId}`)
      ) {
        names.add(block.pluginName)
      }
    }
    return [...names]
  }, [allPluginBlocks, pendingItems])

  const activeFile = useMemo(() => {
    if (!files.length) return null
    if (selectedKey) {
      const found = files.find(
        (file) => `${file.targetId}:${file.path}` === selectedKey,
      )
      if (found) return found
    }
    return (
      files.find((file) =>
        file.pluginBlocks.some((block) => block.status === 'orphaned'),
      ) ??
      files.find((file) => file.exists) ??
      files[0]
    )
  }, [files, selectedKey])

  async function openCleanPreview(
    items: CleanInstructionBlockTarget[],
    actionKey: string,
  ) {
    if (!items.length) return
    setPreviewingKey(actionKey)
    try {
      const result = await request('preview-clean-instruction-blocks', {
        items,
      })
      if (!result.previews.length) {
        message.info('未找到可清理的区块，已自动刷新状态')
        await scanFiles()
        return
      }
      setPendingItems(items)
      setPreviews(result.previews)
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setPreviewingKey(null)
    }
  }

  async function confirmClean() {
    if (!pendingItems.length) return
    setApplying(true)
    try {
      const result = await request('apply-clean-instruction-blocks', {
        items: pendingItems,
      })
      const removedCount = result.cleaned.reduce(
        (sum, item) => sum + item.blockIds.length,
        0,
      )
      setPendingItems([])
      setPreviews([])
      message.success(`已清理 ${removedCount} 处插件规则区块`)
      await scanFiles()
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setApplying(false)
    }
  }

  if (loading && !files.length) {
    return (
      <div className="w-full flex flex-col gap-4">
        <Skeleton active paragraph={{ rows: 6 }} />
      </div>
    )
  }

  if (loadError && !files.length) {
    return (
      <Alert
        type="error"
        showIcon
        title="读取各平台全局规则文件失败"
        description={loadError}
        action={
          <Button size="small" onClick={() => void scanFiles()}>
            重试
          </Button>
        }
      />
    )
  }

  return (
    <div className="w-full flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap text-xs text-[var(--aw-text-muted)]">
          <span>
            已检查本机 {files.length} 个平台全局规则文件（只读查看，防止误改）
          </span>
          {orphanItems.length > 0 ? (
            <Tag
              variant="filled"
              color="red"
              icon={<ExclamationCircleOutlined />}
              className="m-0! text-[11px]"
            >
              发现 {orphanItems.length} 处插件卸载残留
            </Tag>
          ) : (
            <Tag
              variant="filled"
              color="green"
              icon={<CheckCircleOutlined />}
              className="m-0! text-[11px]"
            >
              无插件卸载残留
            </Tag>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            icon={<ReloadOutlined spin={refreshing} />}
            loading={refreshing}
            onClick={() => void scanFiles()}
          >
            重新扫描
          </Button>
          <Button
            danger
            type={orphanItems.length > 0 ? 'primary' : 'default'}
            icon={<DeleteOutlined />}
            loading={previewingKey === 'orphans'}
            disabled={orphanItems.length === 0 || previewingKey !== null}
            onClick={() => void openCleanPreview(orphanItems, 'orphans')}
          >
            一键清理残留
            {orphanItems.length > 0 ? `（${orphanItems.length}）` : ''}
          </Button>
        </div>
      </div>

      {loadError && (
        <Alert
          type="error"
          showIcon
          title="最近一次刷新失败"
          description={loadError}
        />
      )}

      <PlatformInstructionBlocksCard
        blocks={allPluginBlocks}
        previewingKey={previewingKey}
        onJumpToBlock={(fileKey, line) => {
          setSelectedKey(fileKey)
          setScrollToLine((prev) => ({
            fileKey,
            line,
            seq: (prev?.seq ?? 0) + 1,
          }))
        }}
        onPreviewClean={(items, actionKey) =>
          void openCleanPreview(items, actionKey)
        }
      />

      {files.length === 0 ? (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] py-12">
          <Empty description="当前未检测到支持全局规则的已安装平台" />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-[220px_minmax(0,1fr)] lg:grid-cols-[240px_minmax(0,1fr)] gap-4 items-start">
          <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] p-2 flex flex-col gap-1">
            {files.map((file) => {
              const key = `${file.targetId}:${file.path}`
              const active = activeFile
                ? `${activeFile.targetId}:${activeFile.path}` === key
                : false
              const orphans = file.pluginBlocks.filter(
                (b) => b.status === 'orphaned',
              ).length
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSelectedKey(key)}
                  className={`w-full text-left px-3 py-2 rounded-lg border border-solid cursor-pointer transition-all flex flex-col gap-0.5 ${
                    active
                      ? 'bg-[var(--aw-subtle)] border-[var(--aw-border)] text-[var(--aw-text)]'
                      : 'bg-transparent border-transparent text-[var(--aw-text-secondary)] hover:bg-[var(--aw-hover)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium truncate">
                      {file.targetName}
                      {file.isOverride ? ' (Override)' : ''}
                    </span>
                    {orphans > 0 ? (
                      <Tag
                        variant="filled"
                        color="red"
                        className="m-0! text-[10px] px-1.5! shrink-0"
                      >
                        {orphans} 处残留
                      </Tag>
                    ) : !file.exists ? (
                      <span className="text-[11px] text-[var(--aw-text-muted)] shrink-0">
                        未创建
                      </span>
                    ) : null}
                  </div>
                  <span className="text-[11px] font-mono text-[var(--aw-text-muted)] truncate">
                    {fileBasename(file.path)}
                  </span>
                </button>
              )
            })}
          </div>

          {activeFile && (
            <PlatformInstructionViewer
              file={activeFile}
              scrollToLine={scrollToLine}
            />
          )}
        </div>
      )}

      <InstructionDiffModal
        open={previews.length > 0}
        previews={previews}
        activePluginNames={activePendingPluginNames}
        applying={applying}
        onCancel={() => {
          if (applying) return
          setPendingItems([])
          setPreviews([])
        }}
        onConfirm={() => void confirmClean()}
      />
    </div>
  )
}
