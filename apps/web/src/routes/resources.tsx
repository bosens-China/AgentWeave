import { createFileRoute } from '@tanstack/react-router'
import { ResourcesPage } from '../features/central/resources-route-page'
import { validateResourceSearch } from '../features/central/resource-search'
export const Route = createFileRoute('/resources')({
  validateSearch: validateResourceSearch,
  component: ResourcesRoute,
})
function ResourcesRoute() {
  return <ResourcesPage kind={Route.useSearch().kind} />
}
