import { createFileRoute } from '@tanstack/react-router'
import { LocalCheckPage } from '../features/import/local-check-page'
import { useAppContext } from '../lib/app-context'
export const Route = createFileRoute('/local')({ component: LocalRoute })
function LocalRoute() {
  const { data, load, registerLocalRefresh, setLocalLoading } = useAppContext()
  return (
    <LocalCheckPage
      initialized={data?.initialized ?? true}
      onChanged={load}
      onRegisterRefresh={registerLocalRefresh}
      onLoadingChange={setLocalLoading}
    />
  )
}
