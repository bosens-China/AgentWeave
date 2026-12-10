import { createFileRoute } from '@tanstack/react-router'
import { ResourcesPage } from '../features/central/resources-route-page'

export const Route = createFileRoute('/plugins')({
  component: PluginsRoute,
})

function PluginsRoute() {
  return <ResourcesPage kind="plugin" />
}
