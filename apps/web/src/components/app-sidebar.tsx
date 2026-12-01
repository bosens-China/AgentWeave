import { isPendingStatus } from '@agentweave/protocol'
import { Tooltip } from 'antd'
import {
  DesktopOutlined,
  GithubOutlined,
  ScanOutlined,
  SettingOutlined,
} from '@ant-design/icons'
import type {
  GithubStatus,
  Overview,
  ResourceKind,
  TargetSyncStatus,
} from '@agentweave/protocol'
import type { AppRoute, NavDestination } from '../hooks/use-app-route'
import { kindOptions, resourceKinds } from '../lib/resource-kinds'
import { resourceKey } from '../lib/api'
import { BrandLogo } from './brand-logo'

function NavButton({
  active,
  icon,
  label,
  trailing,
  onClick,
}: {
  active: boolean
  icon: React.ReactNode
  label: string
  trailing?: React.ReactNode
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center justify-between gap-2 w-full px-3 py-2 rounded-lg text-[13.5px] cursor-pointer transition-all border border-solid text-left ${
        active
          ? 'bg-[var(--aw-surface)] text-[var(--aw-text)] font-medium border-[var(--aw-border)] shadow-[0_1px_2px_rgba(0,0,0,0.05)]'
          : 'bg-transparent text-[var(--aw-text-secondary)] border-transparent hover:bg-[var(--aw-hover)] hover:text-[var(--aw-text)]'
      }`}
    >
      <span className="inline-flex items-center gap-2.5 min-w-0">
        <span
          className={`text-sm shrink-0 ${
            active ? 'text-[var(--aw-text)]' : 'text-[var(--aw-text-muted)]'
          }`}
        >
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </span>
      {trailing && <span className="shrink-0">{trailing}</span>}
    </button>
  )
}

export function AppSidebar({
  route,
  data,
  syncStatuses,
  githubStatus,
  onNavigate,
}: {
  route: AppRoute
  data: Overview | null
  syncStatuses: TargetSyncStatus[]
  githubStatus: GithubStatus[]
  onNavigate: (destination: NavDestination) => void
}) {
  const kindCounts = new Map<ResourceKind, number>()
  for (const resource of data?.resources ?? [])
    kindCounts.set(resource.kind, (kindCounts.get(resource.kind) ?? 0) + 1)

  const detectedTargets = (data?.targets ?? []).filter((t) => t.detected)
  const syncByTarget = new Map(
    syncStatuses.map((item) => [item.targetId, item]),
  )
  const hasGithubUpdate = githubStatus.some((row) => row.status === 'update')
  const shortWorkspace = data?.workspacePath
    ? data.workspacePath.replace(/^\/Users\/[^/]+/, '~')
    : ''

  return (
    <aside className="w-[228px] shrink-0 bg-[var(--aw-sidebar)] border-r border-r-solid border-[var(--aw-border)] flex flex-col h-screen sticky top-0 select-none">
      <div className="h-14 px-4 flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={() =>
            onNavigate({ to: '/resources', search: { kind: 'skill' } })
          }
          className="inline-flex items-center gap-2.5 border-0 bg-transparent p-0 cursor-pointer"
        >
          <BrandLogo size={24} />
          <span className="text-[15px] font-semibold tracking-tight text-[var(--aw-text)]">
            AgentWeave
          </span>
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2.5 py-2 flex flex-col gap-5">
        <div className="flex flex-col gap-0.5">
          <div className="px-3 pb-1 text-[11px] font-medium text-[var(--aw-text-muted)]">
            中央仓库
          </div>
          {kindOptions.map(({ value, label }) => {
            const Icon = resourceKinds[value].icon
            const count = kindCounts.get(value) ?? 0
            return (
              <NavButton
                key={value}
                active={route.section === 'resources' && route.kind === value}
                icon={<Icon />}
                label={label}
                trailing={
                  count > 0 ? (
                    <span className="text-xs text-[var(--aw-text-muted)] tabular-nums">
                      {count}
                    </span>
                  ) : null
                }
                onClick={() =>
                  onNavigate({ to: '/resources', search: { kind: value } })
                }
              />
            )
          })}
        </div>

        {detectedTargets.length > 0 && (
          <div className="flex flex-col gap-0.5">
            <div className="px-3 pb-1 text-[11px] font-medium text-[var(--aw-text-muted)]">
              平台
            </div>
            {detectedTargets.map((target) => {
              const statusEntry = syncByTarget.get(target.id)
              const values = (data?.resources ?? [])
                .filter((resource) =>
                  (target.deliveryKinds ?? target.kinds).includes(
                    resource.kind,
                  ),
                )
                .map((resource) => statusEntry?.statuses[resourceKey(resource)])
              const pending = values.filter(isPendingStatus).length
              const active =
                route.section === 'agent' &&
                (route.targetId === target.id ||
                  (!route.targetId && detectedTargets[0]?.id === target.id))
              return (
                <NavButton
                  key={target.id}
                  active={active}
                  icon={<DesktopOutlined />}
                  label={target.name}
                  trailing={
                    statusEntry?.error ? (
                      <span className="inline-block size-2 rounded-full bg-[#ef4444]" />
                    ) : values.includes(undefined) ? null : pending > 0 ? (
                      <span
                        aria-label={`${pending} 项待同步${values.includes('error') ? `，${values.filter((value) => value === 'error').length} 项无法分发` : ''}`}
                        className={`text-xs tabular-nums ${values.includes('error') ? 'text-[#ef4444]' : 'text-[var(--aw-text-muted)]'}`}
                      >
                        {pending}
                      </span>
                    ) : values.includes('error') ? (
                      <span
                        title="存在无法分发的资源"
                        className="inline-block size-2 rounded-full bg-[#ef4444]"
                      />
                    ) : values.includes('partial') ? (
                      <span
                        title="部分组件未交付"
                        className="inline-block size-1.5 rounded-full bg-[#f59e0b]"
                      />
                    ) : values.length > 0 ? (
                      <span className="inline-block size-1.5 rounded-full bg-[#10b981]" />
                    ) : null
                  }
                  onClick={() =>
                    onNavigate({ to: '/agents', search: { target: target.id } })
                  }
                />
              )
            })}
          </div>
        )}

        <div className="flex flex-col gap-0.5">
          <div className="px-3 pb-1 text-[11px] font-medium text-[var(--aw-text-muted)]">
            来源与采集
          </div>
          <NavButton
            active={route.section === 'local'}
            icon={<ScanOutlined />}
            label="本机发现"
            trailing={
              data && !data.initialized ? (
                <span className="inline-block size-2 rounded-full bg-[#4f46e5]" />
              ) : null
            }
            onClick={() => onNavigate({ to: '/local' })}
          />
          <NavButton
            active={route.section === 'github'}
            icon={<GithubOutlined />}
            label="GitHub 来源"
            trailing={
              hasGithubUpdate ? (
                <span className="inline-block size-2 rounded-full bg-[#f59e0b]" />
              ) : (data?.sources.length ?? 0) > 0 ? (
                <span className="text-xs text-[var(--aw-text-muted)] tabular-nums">
                  {data?.sources.length}
                </span>
              ) : null
            }
            onClick={() => onNavigate({ to: '/github' })}
          />
        </div>
      </nav>

      <div className="px-2.5 py-2.5 border-t border-t-solid border-[var(--aw-border)] shrink-0 flex flex-col gap-1.5">
        <NavButton
          active={route.section === 'settings'}
          icon={<SettingOutlined />}
          label="设置"
          onClick={() => onNavigate({ to: '/settings' })}
        />
        {shortWorkspace && (
          <Tooltip title={`中央仓库目录：${data?.workspacePath}`}>
            <div className="flex items-center gap-2 px-3 py-1 text-xs text-[var(--aw-text-muted)] min-w-0">
              <span className="inline-block size-2 rounded-full bg-[#10b981] shrink-0" />
              <span className="truncate font-mono">{shortWorkspace}</span>
            </div>
          </Tooltip>
        )}
      </div>
    </aside>
  )
}
