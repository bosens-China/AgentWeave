import { lazy, Suspense, useCallback, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App, Button, ConfigProvider, Spin, Tooltip, theme } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { SyncOutlined } from '@ant-design/icons'
import type { Resource, ResourceKind } from '@agentweave/protocol'
import 'antd/dist/reset.css'
import 'virtual:uno.css'
import { AppSidebar } from './components/app-sidebar'
import { AddGithubDialog, PageFailure } from './components/shared'
import { useAppRoute } from './hooks/use-app-route'
import { useTheme, type ThemeMode } from './hooks/use-theme'
import { useWorkspaceData } from './hooks/use-workspace-data'
import { resourceKey } from './lib/api'
import { resourceKinds, useConfirmDiscard } from './lib/resource-kinds'
import type { SyncRequest } from './features/sync/sync-shared'

const CentralResourceList = lazy(() =>
  import('./features/central/central-resource-list').then(
    ({ CentralResourceList }) => ({ default: CentralResourceList }),
  ),
)
const AgentDetailPage = lazy(() =>
  import('./features/sync/agent-detail-page').then(({ AgentDetailPage }) => ({
    default: AgentDetailPage,
  })),
)
const GithubSourcesPage = lazy(() =>
  import('./features/github/github-sources-page').then(
    ({ GithubSourcesPage }) => ({ default: GithubSourcesPage }),
  ),
)
const SettingsPage = lazy(() =>
  import('./features/settings/settings-page').then(({ SettingsPage }) => ({
    default: SettingsPage,
  })),
)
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
const LocalCheckPage = lazy(() =>
  import('./features/import/local-check-page').then(({ LocalCheckPage }) => ({
    default: LocalCheckPage,
  })),
)

function AppShell({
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
  const activeAgentStatus = activeAgent
    ? syncStatuses.find((item) => item.targetId === activeAgent.id)
    : undefined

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
    <div className="flex min-h-screen bg-[var(--aw-bg)] text-[var(--aw-text)]">
      <AppSidebar
        route={route}
        data={data}
        syncStatuses={syncStatuses}
        githubStatus={githubStatus}
        onNavigate={(to) => void navigate(to)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-10 h-13 px-6 lg:px-8 flex items-center justify-between gap-4 border-b border-b-solid border-[var(--aw-divider)] bg-[var(--aw-bg)]/90 backdrop-blur">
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

        <main className="flex-1 px-6 lg:px-8 py-6">
          {error && (
            <div className="mb-4">
              <PageFailure error={error} onRetry={() => load()} />
            </div>
          )}
          <Suspense fallback={null}>
            {route.section === 'settings' ? (
              <SettingsPage
                themeMode={themeMode}
                onThemeChange={onThemeChange}
              />
            ) : route.section === 'local' ? (
              <LocalCheckPage
                initialized={data?.initialized ?? true}
                onChanged={load}
                onRestore={previewSync}
                onDirtyChange={setLocalDirty}
                onRegisterRefresh={registerLocalRefresh}
                onLoadingChange={setLocalLoading}
              />
            ) : !data && !error ? (
              <div className="flex items-center justify-center gap-2 py-24 text-sm text-[var(--aw-text-muted)]">
                <Spin />
                <span>加载中…</span>
              </div>
            ) : (
              data &&
              (route.section === 'resources' ? (
                <CentralResourceList
                  key={route.kind}
                  kind={route.kind}
                  data={data}
                  syncStatuses={syncStatuses}
                  syncChecking={syncChecking}
                  syncError={syncError}
                  onCheckSync={checkSync}
                  onOpen={(resource, resourceKind) => {
                    if (resource)
                      setOpenedResource({
                        resource,
                        kind: resource.kind,
                        revision: data.resourceRevisions[resourceKey(resource)],
                      })
                    else if (resourceKind)
                      setOpenedResource({ resource: null, kind: resourceKind })
                  }}
                  onPreviewSync={previewSync}
                  onPreviewResource={previewResource}
                  onGoLocal={() => void navigate('/local')}
                />
              ) : route.section === 'agent' ? (
                <AgentDetailPage
                  key={activeAgent?.id ?? 'none'}
                  target={activeAgent}
                  data={data}
                  targetStatus={activeAgentStatus}
                  checking={checking || syncChecking}
                  syncError={syncError}
                  onRetrySync={() => void checkSync()}
                  onPreview={previewSync}
                />
              ) : (
                <GithubSourcesPage
                  data={data}
                  githubStatus={githubStatus}
                  githubChecking={githubChecking}
                  githubError={githubError}
                  onCheckGithub={checkGithub}
                  onAddGithub={() => setAddGithub(true)}
                  onChanged={load}
                />
              ))
            )}
          </Suspense>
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

function RootApp() {
  const { mode, setMode, isDark } = useTheme()
  return (
    <ConfigProvider
      locale={zhCN}
      button={{ autoInsertSpace: false }}
      modal={{ styles: { header: { marginBottom: 16 } } }}
      theme={{
        algorithm: isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: isDark
          ? {
              colorPrimary: '#f4f4f6',
              colorPrimaryHover: '#e4e4e7',
              colorPrimaryActive: '#d4d4d8',
              colorTextLightSolid: '#111214',
              colorPrimaryBg: '#262830',
              colorPrimaryBgHover: '#2e303a',
              colorPrimaryBorder: '#3a3d48',
              colorPrimaryBorderHover: '#4c505e',
              colorLink: '#f4f4f6',
              colorLinkHover: '#a1a5b0',
              colorBgLayout: '#111214',
              colorBgContainer: '#1b1c20',
              colorBgElevated: '#22242a',
              colorBorder: '#2c2e36',
              colorBorderSecondary: '#25272e',
              borderRadius: 10,
            }
          : {
              colorPrimary: '#18181b',
              colorPrimaryHover: '#27272a',
              colorPrimaryActive: '#09090b',
              colorPrimaryBg: '#f4f4f5',
              colorPrimaryBgHover: '#e4e4e7',
              colorPrimaryBorder: '#d4d4d8',
              colorPrimaryBorderHover: '#a1a1aa',
              colorLink: '#18181b',
              colorLinkHover: '#52525b',
              colorBgLayout: '#fafafa',
              colorBorderSecondary: '#ececef',
              borderRadius: 10,
            },
        components: {
          Layout: {
            bodyBg: isDark ? '#111214' : '#fafafa',
            headerBg: isDark ? '#111214' : '#fafafa',
            siderBg: isDark ? '#16171a' : '#f5f5f7',
          },
          Segmented: isDark
            ? {
                trackBg: '#1b1c20',
                itemSelectedBg: '#2e313b',
                itemSelectedColor: '#ffffff',
                itemColor: '#a1a5b0',
                itemHoverColor: '#f4f4f6',
                itemHoverBg: 'rgba(255, 255, 255, 0.05)',
              }
            : {
                trackBg: '#f0f0f3',
                itemSelectedBg: '#ffffff',
                itemSelectedColor: '#18181b',
                itemColor: '#52525b',
              },
          Table: {
            headerBg: isDark ? '#1b1c20' : '#fafafa',
            rowHoverBg: isDark ? '#22242a' : '#fafafa',
            rowSelectedBg: isDark ? '#262830' : '#f4f4f5',
            rowSelectedHoverBg: isDark ? '#2d303a' : '#ededf0',
          },
        },
      }}
    >
      <App>
        <AppShell themeMode={mode} onThemeChange={setMode} />
      </App>
    </ConfigProvider>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('找不到网页根节点。')
createRoot(root).render(<RootApp />)
