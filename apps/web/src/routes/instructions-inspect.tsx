import { createFileRoute } from '@tanstack/react-router'
import { PlatformInstructionsPage } from '../features/instructions/platform-instructions-page'

export const Route = createFileRoute('/instructions-inspect')({
  component: PlatformInstructionsPage,
})
