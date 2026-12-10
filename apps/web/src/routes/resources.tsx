import { createFileRoute, redirect } from '@tanstack/react-router'
import { ResourcesPage } from '../features/central/resources-route-page'
import { validateResourceSearch } from '../features/central/resource-search'

export const Route = createFileRoute('/resources')({
  validateSearch: validateResourceSearch,
  beforeLoad: ({ search }) => {
    if (search.kind === 'plugin') {
      throw redirect({ to: '/plugins' })
    }
  },
  component: ResourcesRoute,
})

function ResourcesRoute() {
  const { kind } = Route.useSearch()
  return <ResourcesPage kind={kind === 'plugin' ? 'skill' : kind} />
}
