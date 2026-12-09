import { createFileRoute } from '@tanstack/react-router'
import { PlatformsPage } from '../features/sync/platforms-page'
import { useAppContext } from '../lib/app-context'

export const Route = createFileRoute('/agents')({
  validateSearch: (search: Record<string, unknown>) => ({
    target: typeof search.target === 'string' ? search.target : undefined,
  }),
  component: AgentRoute,
})

function AgentRoute() {
  const { data, syncStatuses, syncError, checkSync, previewSync, load } =
    useAppContext()
  if (!data) return null
  return (
    <PlatformsPage
      data={data}
      syncStatuses={syncStatuses}
      syncError={syncError}
      onRetrySync={checkSync}
      onPreviewSync={previewSync}
      onChanged={load}
    />
  )
}
