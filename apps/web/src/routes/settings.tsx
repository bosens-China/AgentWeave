import { createFileRoute } from '@tanstack/react-router'
import { SettingsPage } from '../features/settings/settings-page'
import { useAppContext } from '../lib/app-context'
export const Route = createFileRoute('/settings')({ component: SettingsRoute })
function SettingsRoute() {
  const { themeMode, onThemeChange } = useAppContext()
  return <SettingsPage themeMode={themeMode} onThemeChange={onThemeChange} />
}
