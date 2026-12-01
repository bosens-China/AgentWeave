import { createFileRoute } from '@tanstack/react-router'
import { AgentDetailPage } from '../features/sync/agent-detail-page'
import { useAppContext } from '../lib/app-context'
export const Route = createFileRoute('/agents')({
  validateSearch: (search: Record<string, unknown>) => ({
    target: typeof search.target === 'string' ? search.target : undefined,
  }),
  component: AgentRoute,
})
function AgentRoute() {
  const { target: targetId } = Route.useSearch()
  const {
    data,
    syncStatuses,
    checking,
    syncChecking,
    syncError,
    checkSync,
    previewSync,
  } = useAppContext()
  if (!data) return null
  const targets = data.targets.filter((target) => target.detected)
  const target =
    targets.find((item) => item.id === targetId) ?? targets[0] ?? null
  return (
    <AgentDetailPage
      key={target?.id ?? 'none'}
      target={target}
      data={data}
      targetStatus={syncStatuses.find((item) => item.targetId === target?.id)}
      checking={checking || syncChecking}
      syncError={syncError}
      onRetrySync={checkSync}
      onPreview={previewSync}
    />
  )
}
