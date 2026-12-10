import { Tooltip } from 'antd'
import {
  AppstoreOutlined,
  BlockOutlined,
  DesktopOutlined,
  FileTextOutlined,
  ScanOutlined,
  SettingOutlined,
} from '@ant-design/icons'
import type { GithubStatus, Overview } from '@agentweave/protocol'
import type { AppRoute, NavDestination } from '../hooks/use-app-route'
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
  githubStatus,
  onNavigate,
}: {
  route: AppRoute
  data: Overview | null
  githubStatus: GithubStatus[]
  onNavigate: (destination: NavDestination) => void
}) {
  const pluginCount = (data?.resources ?? []).filter(
    (resource) => resource.kind === 'plugin',
  ).length
  const skillMcpCount = (data?.resources ?? []).filter(
    (resource) => resource.kind === 'skill' || resource.kind === 'mcp',
  ).length
  const detectedCount = (data?.targets ?? []).filter((t) => t.detected).length
  const hasGithubUpdate = githubStatus.some((row) => row.status === 'update')
  const needsInit = Boolean(data && !data.initialized)
  const shortWorkspace = data?.workspacePath
    ? data.workspacePath
        .replace(/^\/(?:Users|home)\/[^/]+/, '~')
        .replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~')
    : ''

  return (
    <aside className="w-[220px] shrink-0 bg-[var(--aw-sidebar)] border-r border-r-solid border-[var(--aw-border)] flex flex-col h-screen sticky top-0 select-none">
      <div className="h-14 px-4 flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={() => onNavigate({ to: '/plugins' })}
          className="inline-flex items-center gap-2.5 border-0 bg-transparent p-0 cursor-pointer"
        >
          <BrandLogo size={24} />
          <span className="text-[15px] font-semibold tracking-tight text-[var(--aw-text)]">
            AgentWeave
          </span>
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2.5 py-2 flex flex-col gap-1">
        <NavButton
          active={route.section === 'plugins'}
          icon={<BlockOutlined />}
          label="插件"
          trailing={
            pluginCount > 0 ? (
              <span className="text-xs text-[var(--aw-text-muted)] tabular-nums">
                {pluginCount}
              </span>
            ) : null
          }
          onClick={() => onNavigate({ to: '/plugins' })}
        />

        <NavButton
          active={route.section === 'resources'}
          icon={<AppstoreOutlined />}
          label="Skills & MCP"
          trailing={
            skillMcpCount > 0 ? (
              <span className="text-xs text-[var(--aw-text-muted)] tabular-nums">
                {skillMcpCount}
              </span>
            ) : null
          }
          onClick={() =>
            onNavigate({
              to: '/resources',
              search: {
                kind: route.section === 'resources' ? route.kind : 'skill',
              },
            })
          }
        />

        <NavButton
          active={route.section === 'instructions'}
          icon={<FileTextOutlined />}
          label="全局规则"
          onClick={() => onNavigate({ to: '/instructions' })}
        />

        <NavButton
          active={route.section === 'local' || route.section === 'github'}
          icon={<ScanOutlined />}
          label="发现与导入"
          trailing={
            needsInit ? (
              <span className="inline-block size-2 rounded-full bg-[#4f46e5]" />
            ) : hasGithubUpdate ? (
              <span className="inline-block size-2 rounded-full bg-[#f59e0b]" />
            ) : null
          }
          onClick={() => onNavigate({ to: '/local' })}
        />

        <NavButton
          active={route.section === 'agent'}
          icon={<DesktopOutlined />}
          label="平台"
          trailing={
            detectedCount > 0 ? (
              <span className="text-xs text-[var(--aw-text-muted)] tabular-nums">
                {detectedCount}
              </span>
            ) : null
          }
          onClick={() =>
            onNavigate({ to: '/agents', search: { target: undefined } })
          }
        />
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
