import { lazy, Suspense, useCallback, useRef, useState } from 'react'
import { Outlet } from '@tanstack/react-router'
import { Button, Spin, Tooltip } from 'antd'
import { SyncOutlined } from '@ant-design/icons'
import type { Resource, ResourceKind } from '@agentweave/protocol'
import { AppSidebar } from './components/app-sidebar'
import { AddGithubDialog, PageFailure } from './components/shared'
import { AppContext } from './lib/app-context'
import { useAppRoute } from './hooks/use-app-route'
import { useWorkspaceData } from './hooks/use-workspace-data'
import type { ThemeMode } from './hooks/use-theme'
import { resourceKey } from './lib/api'
import { resourceKinds, useConfirmDiscard } from './lib/resource-kinds'
import type { SyncRequest } from './features/sync/sync-shared'

const ResourceDrawer = lazy(() =>
  import('./features/resources/resource-drawer').then(({ ResourceDrawer }) => ({
    default: ResourceDrawer,
  })),
)
const SyncDialog = lazy(() =>
  import('./features/sync/sync-dialog').then(({ SyncDialog }) => ({
    default: SyncDialog,
  })),
)

export function AppShell({
  themeMode,
  onThemeChange,
}: {
  themeMode: ThemeMode
  onThemeChange: (mode: ThemeMode) => void
}) {
  const confirmDiscard = useConfirmDiscard()
  const { route, setLocalDirty, handleInitialLoaded, navigate } =
    useAppRoute(confirmDiscard)

  const [addGithub, setAddGithub] = useState(false)
  const [localLoading, setLocalLoading] = useState(false)
  const localRefreshRef = useRef<(() => void) | null>(null)
  const registerLocalRefresh = useCallback((fn: (() => void) | null) => {
    localRefreshRef.current = fn
  }, [])
  const [openedResource, setOpenedResource] = useState<{
    resource: Resource | null
    kind: ResourceKind
    revision?: string
  } | null>(null)
  const [sync, setSync] = useState<{
    scope: SyncRequest
    refresh?: () => void
  } | null>(null)

  const {
    data,
    error,
    checking,
    load,
    githubStatus,
    githubChecking,
    githubError,
    checkGithub,
    syncStatuses,
    syncChecking,
    syncError,
    checkSync,
  } = useWorkspaceData(handleInitialLoaded)

  function previewSync(scope: SyncRequest, refresh?: () => void) {
    setSync({ scope, refresh })
  }

  function previewResource(
    resource: Resource,
    plugin?: Resource,
    preselectTargetIds?: string[],
  ) {
    const key = resourceKey(resource)
    const qualified = plugin ? `${resourceKey(plugin)}/${key}` : key
    previewSync({
      kinds: [resource.kind],
      keys: [qualified],
      preselectTargetIds,
    })
  }

  const detectedTargets = (data?.targets ?? []).filter((t) => t.detected)
  const activeAgent =
    route.section === 'agent'
      ? (detectedTargets.find((t) => t.id === route.targetId) ??
        detectedTargets[0] ??
        null)
      : null

  const breadcrumb: [string, string] =
    route.section === 'resources'
      ? ['中央仓库', resourceKinds[route.kind].label]
      : route.section === 'agent'
        ? ['平台', activeAgent?.name ?? 'Agent']
        : route.section === 'github'
          ? ['来源与采集', 'GitHub 来源']
          : route.section === 'settings'
            ? ['系统', '设置']
            : ['来源与采集', '本机发现']

  return (
    <div
      className={`flex min-h-screen bg-[var(--aw-bg)] text-[var(--aw-text)] ${route.section === 'agent' ? 'lg:h-screen lg:overflow-hidden' : ''}`}
    >
      <AppSidebar
        route={route}
        data={data}
        syncStatuses={syncStatuses}
        githubStatus={githubStatus}
        onNavigate={(to) => void navigate(to)}
      />

      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        <header className="sticky top-0 z-10 h-13 shrink-0 px-6 lg:px-8 flex items-center justify-between gap-4 border-b border-b-solid border-[var(--aw-divider)] bg-[var(--aw-bg)]/90 backdrop-blur">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="text-[var(--aw-text-muted)]">{breadcrumb[0]}</span>
            <span className="opacity-35">/</span>
            <span className="font-medium text-[var(--aw-text)] truncate">
              {breadcrumb[1]}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {route.section !== 'settings' && (
              <Tooltip
                title={route.section === 'local' ? '重新扫描' : '刷新状态'}
              >
                <Button
                  type="text"
                  aria-label={
                    route.section === 'local' ? '重新扫描' : '刷新状态'
                  }
                  className="cursor-pointer! hover:bg-[var(--aw-hover)]!"
                  icon={
                    <SyncOutlined
                      spin={
                        route.section === 'local'
                          ? localLoading
                          : checking || syncChecking
                      }
                    />
                  }
                  onClick={() => {
                    if (route.section === 'local') localRefreshRef.current?.()
                    else void load()
                  }}
                  disabled={route.section === 'local' ? localLoading : checking}
                />
              </Tooltip>
            )}
          </div>
        </header>

        <main
          className={`flex-1 px-6 lg:px-8 py-6 ${route.section === 'agent' ? 'lg:min-h-0 lg:flex lg:flex-col' : ''}`}
        >
          {error && (
            <div className="mb-4">
              <PageFailure error={error} onRetry={() => load()} />
            </div>
          )}
          {!data &&
          !error &&
          route.section !== 'local' &&
          route.section !== 'settings' ? (
            <div className="flex items-center justify-center gap-2 py-24 text-sm text-[var(--aw-text-muted)]">
              <Spin />
              <span>加载中…</span>
            </div>
          ) : (
            <AppContext.Provider
              value={{
                data,
                error,
                checking,
                syncStatuses,
                syncChecking,
                syncError,
                checkSync,
                githubStatus,
                githubChecking,
                githubError,
                checkGithub,
                load,
                previewSync,
                previewResource,
                setOpenedResource,
                setAddGithub,
                setLocalDirty,
                registerLocalRefresh,
                setLocalLoading,
                themeMode,
                onThemeChange,
              }}
            >
              <Outlet />
            </AppContext.Provider>
          )}
        </main>
      </div>

      {addGithub && (
        <AddGithubDialog onClose={() => setAddGithub(false)} onDone={load} />
      )}
      <Suspense fallback={null}>
        {openedResource && (
          <ResourceDrawer
            {...openedResource}
            onClose={() => setOpenedResource(null)}
            onChanged={load}
            onPreview={previewResource}
          />
        )}
        {sync && data && (
          <SyncDialog
            scope={sync.scope}
            targets={data.targets}
            syncStatuses={syncStatuses}
            onClose={() => setSync(null)}
            onDone={() => {
              sync.refresh?.()
              return load()
            }}
          />
        )}
      </Suspense>
    </div>
  )
}
