import { Card, Empty, Typography } from 'antd'
import { CheckCircleOutlined, DesktopOutlined } from '@ant-design/icons'

export type ImportPlatformItem = {
  id: string
  name: string
  total: number
  inRepoCount: number
  importableCount: number
  selectedCount: number
}

export function ImportPlatformSidebar({
  platforms,
  activeTargetId,
  loading,
  busy,
  totalChosen,
  totalCandidates,
  onSelect,
}: {
  platforms: ImportPlatformItem[]
  activeTargetId: string | null
  loading: boolean
  busy: boolean
  totalChosen: number
  totalCandidates: number
  onSelect: (targetId: string) => void
}) {
  return (
    <Card
      size="small"
      title="本机平台"
      extra={
        <Typography.Text type="secondary" className="text-xs">
          {platforms.length} 个
        </Typography.Text>
      }
      styles={{
        body: {
          padding: 8,
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
        },
      }}
      className="min-w-0 flex flex-col h-auto lg:h-[calc(100vh-236px)] lg:min-h-[380px] lg:max-h-[760px]"
    >
      {platforms.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={loading ? '扫描中…' : '暂无资源'}
          className="my-4"
        />
      ) : (
        <div className="flex flex-col gap-1">
          {platforms.length > 1 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onSelect('__all__')}
              className={`flex items-center justify-between gap-2 w-full px-3 py-2 rounded-md border-0 text-left cursor-pointer transition-colors ${
                activeTargetId === null
                  ? 'bg-[var(--ant-color-primary-bg)] text-[var(--ant-color-primary)] font-medium'
                  : 'bg-transparent text-[var(--ant-color-text)] hover:bg-[var(--ant-color-fill-tertiary)]'
              }`}
            >
              <span className="truncate">全部平台</span>
              <span className="text-xs text-muted shrink-0">
                {totalChosen > 0 ? `已选 ${totalChosen}` : `${totalCandidates}`}
              </span>
            </button>
          )}
          {platforms.map((platform) => {
            const isSelected = activeTargetId === platform.id
            return (
              <button
                key={platform.id}
                type="button"
                disabled={busy}
                onClick={() => onSelect(platform.id)}
                className={`flex items-center justify-between gap-2 w-full px-3 py-2 rounded-md border-0 text-left cursor-pointer transition-colors ${
                  isSelected
                    ? 'bg-[var(--ant-color-primary-bg)] text-[var(--ant-color-primary)] font-medium'
                    : 'bg-transparent text-[var(--ant-color-text)] hover:bg-[var(--ant-color-fill-tertiary)]'
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <DesktopOutlined className="shrink-0 opacity-70" />
                  <span className="truncate">{platform.name}</span>
                </span>
                <span className="text-xs shrink-0">
                  {platform.total === 0 ? null : platform.importableCount ===
                      0 && platform.inRepoCount > 0 ? (
                    <span className="text-[var(--ant-color-success)]">
                      <CheckCircleOutlined /> {platform.inRepoCount}
                    </span>
                  ) : platform.selectedCount > 0 ? (
                    <span className="text-[var(--ant-color-primary)]">
                      {platform.selectedCount}/{platform.importableCount}
                    </span>
                  ) : (
                    <span className="text-muted">
                      {platform.importableCount}
                    </span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </Card>
  )
}
