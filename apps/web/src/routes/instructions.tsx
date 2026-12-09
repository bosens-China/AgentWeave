import { createFileRoute } from '@tanstack/react-router'
import { GlobalInstructionsPage } from '../features/instructions/global-instructions-page'

export const Route = createFileRoute('/instructions')({
  component: GlobalInstructionsPage,
})
