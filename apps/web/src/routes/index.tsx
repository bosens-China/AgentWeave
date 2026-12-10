import { createFileRoute } from '@tanstack/react-router'
import { ResourcesPage } from '../features/central/resources-route-page'
import { validateIndexSearch } from '../features/central/resource-search'

export const Route = createFileRoute('/')({
  validateSearch: validateIndexSearch,
  component: IndexRoute,
})

function IndexRoute() {
  return <ResourcesPage kind={Route.useSearch().kind} />
}
