import { createContext, useContext } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { Resource, ResourceKind } from '@agentweave/protocol'
import type { SyncRequest } from '../features/sync/sync-shared'
import type { ThemeMode } from '../hooks/use-theme'
import type { useWorkspaceData } from '../hooks/use-workspace-data'

type AppContextValue = ReturnType<typeof useWorkspaceData> & {
  previewSync: (scope: SyncRequest, refresh?: () => void) => void
  previewResource: (
    resource: Resource,
    plugin?: Resource,
    preselectTargetIds?: string[],
  ) => void
  setOpenedResource: Dispatch<
    SetStateAction<{
      resource: Resource | null
      kind: ResourceKind
      revision?: string
    } | null>
  >
  setAddGithub: Dispatch<SetStateAction<boolean>>
  setLocalDirty: (dirty: boolean) => void
  registerLocalRefresh: (fn: (() => void) | null) => void
  setLocalLoading: (loading: boolean) => void
  themeMode: ThemeMode
  onThemeChange: (mode: ThemeMode) => void
}
export const AppContext = createContext<AppContextValue | null>(null)
export function useAppContext() {
  const context = useContext(AppContext)
  if (!context) throw new Error('页面缺少应用上下文')
  return context
}
