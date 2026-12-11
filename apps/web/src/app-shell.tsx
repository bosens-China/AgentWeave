import { lazy, Suspense, useCallback, useRef, useState } from 'react'
import { Outlet } from '@tanstack/react-router'
import { Button, Spin, Tooltip } from 'antd'
import { SyncOutlined } from '@ant-design/icons'
import type { Resource, ResourceKind } from '@agentweave/protocol'
import { AppSidebar } from './components/app-sidebar'
import { PageFailure } from './components/shared'
import { AddGithubDialog } from './features/github/add-github-dialog'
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
  import('./features/sync/dialog/sync-dialog').then(({ SyncDialog }) => ({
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
  const syncIdRef = useRef(0)
  const [sync, setSync] = useState<{
    id: number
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
    syncIdRef.current += 1
    setSync({ id: syncIdRef.current, scope, refresh })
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

  const pageTitle =
    route.section === 'plugins'
      ? '插件'
      : route.section === 'resources'
        ? `Skills & MCP · ${resourceKinds[route.kind].label}`
        : route.section === 'instructions'
          ? '全局规则 · 个人规则'
          : route.section === 'instructions-inspect'
            ? '全局规则 · 平台规则检查'
            : route.section === 'agent'
              ? '平台与适配器'
              : route.section === 'github'
                ? '发现与导入 · GitHub 来源'
                : route.section === 'settings'
                  ? '设置'
                  : '发现与导入 · 本机发现'

  return (
    <div className="flex min-h-screen bg-[var(--aw-bg)] text-[var(--aw-text)]">
      <AppSidebar
        route={route}
        data={data}
        githubStatus={githubStatus}
        onNavigate={(to) => void navigate(to)}
      />

      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        <header className="sticky top-0 z-10 h-13 shrink-0 px-6 lg:px-8 flex items-center justify-between gap-4 border-b border-b-solid border-[var(--aw-divider)] bg-[var(--aw-bg)]/90 backdrop-blur">
          <div className="text-sm font-medium text-[var(--aw-text)] truncate">
            {pageTitle}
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

        <main className="flex-1 px-6 lg:px-8 py-6">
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
            key={sync.id}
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
