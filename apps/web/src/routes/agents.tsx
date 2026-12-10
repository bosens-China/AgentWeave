import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Button, Tag } from 'antd'
import { ArrowLeftOutlined } from '@ant-design/icons'
import { AgentDetailPage } from '../features/sync/agent/agent-detail-page'
import { PlatformsPage } from '../features/sync/platforms-page'
import { useAppContext } from '../lib/app-context'

export const Route = createFileRoute('/agents')({
  validateSearch: (search: Record<string, unknown>) => ({
    target: typeof search.target === 'string' ? search.target : undefined,
  }),
  component: AgentRoute,
})

function AgentRoute() {
  const { target: targetId } = Route.useSearch()
  const navigate = useNavigate()
  const {
    data,
    syncStatuses,
    syncChecking,
    syncError,
    checkSync,
    previewSync,
    load,
  } = useAppContext()
  if (!data) return null

  const activeTarget = targetId
    ? (data.targets.find((item) => item.id === targetId) ?? null)
    : null

  if (activeTarget) {
    const targetStatus = syncStatuses.find(
      (item) => item.targetId === activeTarget.id,
    )
    return (
      <div className="w-full flex flex-col gap-4 lg:flex-1 lg:min-h-0">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Button
              size="small"
              icon={<ArrowLeftOutlined />}
              onClick={() =>
                void navigate({ to: '/agents', search: { target: undefined } })
              }
            >
              返回平台列表
            </Button>
            <span className="text-sm font-semibold text-[var(--aw-text)] truncate">
              {activeTarget.name}
            </span>
            <Tag
              variant="filled"
              color={activeTarget.builtin ? 'blue' : 'purple'}
              className="m-0! text-[11px]"
            >
              {activeTarget.builtin ? '内置' : '外部'}
            </Tag>
          </div>
        </div>
        <AgentDetailPage
          target={activeTarget}
          data={data}
          targetStatus={targetStatus}
          checking={syncChecking}
          syncError={syncError}
          onRetrySync={checkSync}
          onPreview={previewSync}
        />
      </div>
    )
  }

  return (
    <PlatformsPage
      data={data}
      syncStatuses={syncStatuses}
      syncError={syncError}
      onRetrySync={checkSync}
      onPreviewSync={previewSync}
      onOpenDetail={(id) =>
        void navigate({ to: '/agents', search: { target: id } })
      }
      onChanged={load}
    />
  )
}
