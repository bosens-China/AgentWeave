import { useEffect, useRef, useState } from 'react'
import { App, Button, Tooltip } from 'antd'
import {
  CheckCircleOutlined,
  CheckOutlined,
  CloudDownloadOutlined,
  CopyOutlined,
  DesktopOutlined,
  ExportOutlined,
  FolderOutlined,
  GithubOutlined,
  MoonOutlined,
  SunOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import type { UpdateCheckResult } from '@agentweave/protocol'
import { BrandLogo } from '../../components/brand-logo'
import type { ThemeMode } from '../../hooks/use-theme'
import { errorMessage, request } from '../../lib/api'
import { useAppContext } from '../../lib/app-context'

const REPO_URL = 'https://github.com/bosens-China/AgentWeave'

const THEME_OPTIONS: Array<{
  value: ThemeMode
  label: string
  hint: string
}> = [
  { value: 'light', label: '浅色', hint: '明亮清爽' },
  { value: 'dark', label: '深色', hint: '低光护眼' },
  { value: 'system', label: '跟随系统', hint: '自动同步外观' },
]

function ThemeMockupPane({ variant }: { variant: 'light' | 'dark' }) {
  const isDark = variant === 'dark'
  const sidebarBg = isDark ? '#16171a' : '#f3f4f6'
  const canvasBg = isDark ? '#111214' : '#fafafa'
  const surfaceBg = isDark ? '#1b1c20' : '#ffffff'
  const borderColor = isDark ? '#2c2e36' : '#e5e7eb'
  const barStrong = isDark ? '#e4e4e7' : '#27272a'
  const barMuted = isDark ? '#3a3d48' : '#d4d4d8'
  const barSubtle = isDark ? '#262830' : '#ececef'

  return (
    <div
      className="flex h-full w-full"
      style={{ backgroundColor: canvasBg }}
      aria-hidden="true"
    >
      <div
        className="w-[30%] h-full p-2.5 flex flex-col gap-2 border-r border-r-solid"
        style={{ backgroundColor: sidebarBg, borderColor }}
      >
        <div
          className="h-2 w-9 rounded-full"
          style={{ backgroundColor: barStrong }}
        />
        <div
          className="h-2 w-full rounded"
          style={{ backgroundColor: barSubtle }}
        />
        <div
          className="h-2 w-4/5 rounded"
          style={{ backgroundColor: barMuted }}
        />
        <div
          className="h-2 w-3/4 rounded mt-auto"
          style={{ backgroundColor: barSubtle }}
        />
      </div>
      <div className="flex-1 p-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div
            className="h-2 w-12 rounded-full"
            style={{ backgroundColor: barMuted }}
          />
          <div
            className="h-2 w-6 rounded-full"
            style={{ backgroundColor: barStrong }}
          />
        </div>
        <div
          className="flex-1 rounded-md border border-solid p-2 flex flex-col gap-2"
          style={{ backgroundColor: surfaceBg, borderColor }}
        >
          <div
            className="h-2 w-3/5 rounded-full"
            style={{ backgroundColor: barStrong }}
          />
          <div
            className="h-1.5 w-4/5 rounded-full"
            style={{ backgroundColor: barMuted }}
          />
          <div
            className="h-1.5 w-2/5 rounded-full"
            style={{ backgroundColor: barSubtle }}
          />
        </div>
      </div>
    </div>
  )
}

function ThemePreviewCard({
  option,
  selected,
  onSelect,
}: {
  option: (typeof THEME_OPTIONS)[number]
  selected: boolean
  onSelect: () => void
}) {
  const icon =
    option.value === 'light' ? (
      <SunOutlined />
    ) : option.value === 'dark' ? (
      <MoonOutlined />
    ) : (
      <DesktopOutlined />
    )

  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={`group text-left rounded-xl p-3 border border-solid transition-all cursor-pointer flex flex-col gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aw-text)]/30 ${
        selected
          ? 'border-[var(--aw-text)] bg-[var(--aw-subtle)]/65 shadow-[0_1px_3px_rgba(0,0,0,0.06)]'
          : 'border-[var(--aw-border)] bg-transparent hover:border-[var(--aw-text-muted)]/60 hover:bg-[var(--aw-surface-hover)]'
      }`}
    >
      <div className="aspect-[16/10] min-h-[92px] max-h-[144px] w-full rounded-lg overflow-hidden border border-solid border-[var(--aw-border)]">
        {option.value === 'system' ? (
          <div className="relative h-full w-full flex">
            <div className="w-1/2 h-full overflow-hidden border-r border-r-solid border-r-[#9ca3af]/40">
              <div className="w-[200%] h-full">
                <ThemeMockupPane variant="light" />
              </div>
            </div>
            <div className="w-1/2 h-full overflow-hidden">
              <div className="w-[200%] h-full -translate-x-1/2">
                <ThemeMockupPane variant="dark" />
              </div>
            </div>
          </div>
        ) : (
          <ThemeMockupPane variant={option.value} />
        )}
      </div>

      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--aw-text)]">
            <span className="text-xs text-[var(--aw-text-secondary)]">
              {icon}
            </span>
            <span>{option.label}</span>
          </div>
          <div className="text-[11px] text-[var(--aw-text-muted)] mt-0.5 truncate">
            {option.hint}
          </div>
        </div>

        <span
          className={`grid place-items-center size-4.5 rounded-full border border-solid shrink-0 transition-colors ${
            selected
              ? 'bg-[var(--aw-text)] border-[var(--aw-text)] text-[var(--aw-surface)]'
              : 'border-[var(--aw-border)] bg-transparent group-hover:border-[var(--aw-text-muted)]'
          }`}
        >
          {selected && <CheckOutlined className="text-[10px]" />}
        </span>
      </div>
    </button>
  )
}

export function SettingsPage({
  themeMode,
  onThemeChange,
}: {
  themeMode: ThemeMode
  onThemeChange: (mode: ThemeMode) => void
}) {
  const { message } = App.useApp()
  const { data } = useAppContext()
  const [version, setVersion] = useState('')
  const [checking, setChecking] = useState(false)
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    request('capabilities', {}, controller.signal)
      .then((cap) => {
        if (!controller.signal.aborted) setVersion(cap.version)
      })
      .catch(() => {
        // ignore
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  async function checkUpdate() {
    setChecking(true)
    try {
      const result = await request('check-update', {})
      setUpdateInfo(result)
      if (result.currentVersion) setVersion(result.currentVersion)
    } catch (error) {
      setUpdateInfo({
        currentVersion: version || '0.0.0',
        hasUpdate: false,
        releaseUrl: `${REPO_URL}/releases`,
        error: errorMessage(error),
      })
    } finally {
      setChecking(false)
    }
  }

  async function copyWorkspacePath() {
    if (!data?.workspacePath) return
    try {
      await navigator.clipboard.writeText(data.workspacePath)
      setCopied(true)
      message.success('已复制中央仓库路径')
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800)
    } catch {
      message.error('复制失败，请手动选中路径复制')
    }
  }

  const currentThemeLabel =
    THEME_OPTIONS.find((item) => item.value === themeMode)?.label ?? themeMode
  const resourceCount = data?.resources.length ?? 0
  const detectedTargetCount =
    data?.targets.filter((target) => target.detected).length ?? 0
  const totalTargetCount = data?.targets.length ?? 0
  const sourceCount = data?.sources.length ?? 0

  return (
    <div className="w-full flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-lg font-semibold tracking-tight text-[var(--aw-text)]">
          偏好设置
        </h1>
        <p className="m-0 text-xs text-[var(--aw-text-muted)]">
          管理界面外观、本机中央仓库存储与版本更新
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.55fr)_minmax(340px,1fr)] gap-5">
        <section className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h2 className="m-0 text-[15px] font-semibold text-[var(--aw-text)]">
                外观
              </h2>
              <p className="m-0 mt-1 text-xs text-[var(--aw-text-muted)]">
                切换浅色、深色，或跟随系统外观自动切换
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-md bg-[var(--aw-subtle)] text-xs text-[var(--aw-text-secondary)] shrink-0">
              当前：{currentThemeLabel}
            </span>
          </div>

          <div
            role="radiogroup"
            aria-label="主题模式"
            className="grid grid-cols-1 sm:grid-cols-3 gap-4"
          >
            {THEME_OPTIONS.map((option) => (
              <ThemePreviewCard
                key={option.value}
                option={option}
                selected={themeMode === option.value}
                onSelect={() => onThemeChange(option.value)}
              />
            ))}
          </div>
        </section>

        <section className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] p-5 sm:p-6 flex flex-col justify-between gap-5">
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3.5">
              <BrandLogo size={42} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="m-0 text-base font-semibold text-[var(--aw-text)]">
                    AgentWeave
                  </h2>
                  {version && (
                    <span className="px-2 py-0.5 rounded-md bg-[var(--aw-subtle)] text-xs font-mono text-[var(--aw-text-secondary)]">
                      v{version}
                    </span>
                  )}
                </div>
                <div className="text-xs text-[var(--aw-text-muted)] mt-0.5">
                  本机 AI Coding Agent 资源同步工具
                </div>
              </div>
            </div>

            <p className="m-0 text-[13px] text-[var(--aw-text-secondary)] leading-relaxed">
              AgentWeave 是面向本机 AI Coding Agent
              的统一资源管理与同步工具，集中管理各平台的
              Skills、MCP、全局指令区块与插件，内置支持 Codex、Claude
              Code、Cursor 与 Antigravity，并允许通过 TS / npm / JSON
              适配器扩展接入其他 Agent。
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg bg-[var(--aw-subtle)]/65 border border-solid border-[var(--aw-divider)] hover:border-[var(--aw-text-muted)]/50 px-3.5 py-2.5 flex flex-col gap-1 no-underline transition-colors min-w-0"
            >
              <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--aw-text-muted)]">
                <GithubOutlined />
                <span>GitHub 仓库</span>
              </span>
              <span className="inline-flex items-center justify-between gap-1.5 text-xs font-mono text-[var(--aw-text)] min-w-0">
                <span className="truncate">bosens-China/AgentWeave</span>
                <ExportOutlined className="text-[11px] opacity-70 shrink-0" />
              </span>
            </a>

            <div className="rounded-lg bg-[var(--aw-subtle)]/65 border border-solid border-[var(--aw-divider)] px-3.5 py-2.5 flex flex-col gap-1 min-w-0">
              <span className="text-[11px] text-[var(--aw-text-muted)]">
                开源协议
              </span>
              <span className="text-xs font-medium text-[var(--aw-text)]">
                MIT License
              </span>
            </div>
          </div>
        </section>

        {data?.workspacePath && (
          <section className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] p-5 sm:p-6 flex flex-col justify-between gap-4">
            <div>
              <h2 className="m-0 text-[15px] font-semibold text-[var(--aw-text)]">
                中央仓库
              </h2>
              <p className="m-0 mt-1 text-xs text-[var(--aw-text-muted)]">
                使用中立统一格式保存全局规则、Skills、MCP 与插件
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--aw-text-secondary)]">
                存储位置
              </span>
              <div className="flex items-center gap-2 rounded-lg bg-[var(--aw-subtle)] border border-solid border-[var(--aw-border)] px-3.5 py-2">
                <FolderOutlined className="text-[var(--aw-text-muted)] shrink-0" />
                <Tooltip title={data.workspacePath}>
                  <code className="flex-1 min-w-0 text-xs font-mono text-[var(--aw-text)] truncate select-all">
                    {data.workspacePath}
                  </code>
                </Tooltip>
                <Button
                  size="small"
                  type="text"
                  icon={copied ? <CheckOutlined /> : <CopyOutlined />}
                  onClick={() => void copyWorkspacePath()}
                  className="shrink-0"
                >
                  {copied ? '已复制' : '复制'}
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-lg bg-[var(--aw-subtle)]/65 border border-solid border-[var(--aw-divider)] px-3.5 py-2.5">
                <div className="text-[11px] text-[var(--aw-text-muted)]">
                  已管理资源
                </div>
                <div className="text-base font-semibold text-[var(--aw-text)] tabular-nums mt-0.5">
                  {resourceCount}
                </div>
              </div>
              <div className="rounded-lg bg-[var(--aw-subtle)]/65 border border-solid border-[var(--aw-divider)] px-3.5 py-2.5">
                <div className="text-[11px] text-[var(--aw-text-muted)]">
                  已检测平台
                </div>
                <div className="text-base font-semibold text-[var(--aw-text)] tabular-nums mt-0.5">
                  {detectedTargetCount}
                  <span className="text-xs font-normal text-[var(--aw-text-muted)]">
                    {' '}
                    / {totalTargetCount}
                  </span>
                </div>
              </div>
              <div className="rounded-lg bg-[var(--aw-subtle)]/65 border border-solid border-[var(--aw-divider)] px-3.5 py-2.5">
                <div className="text-[11px] text-[var(--aw-text-muted)]">
                  GitHub 来源
                </div>
                <div className="text-base font-semibold text-[var(--aw-text)] tabular-nums mt-0.5">
                  {sourceCount}
                </div>
              </div>
            </div>
          </section>
        )}

        <section
          className={`rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] p-5 sm:p-6 flex flex-col justify-between gap-4 ${
            data?.workspacePath ? '' : 'lg:col-span-2'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h2 className="m-0 text-[15px] font-semibold text-[var(--aw-text)]">
                版本更新
              </h2>
              <p className="m-0 mt-1 text-xs text-[var(--aw-text-muted)]">
                检查 GitHub Releases 获取最新稳定版本
              </p>
            </div>
            {version && (
              <span className="px-2.5 py-1 rounded-md bg-[var(--aw-subtle)] text-xs font-mono text-[var(--aw-text-secondary)] shrink-0">
                当前 v{version}
              </span>
            )}
          </div>

          <div className="rounded-lg bg-[var(--aw-subtle)]/65 border border-solid border-[var(--aw-divider)] px-3.5 py-3 text-xs leading-relaxed">
            {checking ? (
              <span className="text-[var(--aw-text-muted)]">
                正在检查最新版本…
              </span>
            ) : updateInfo ? (
              updateInfo.error ? (
                <span className="text-[#ef4444]">
                  检查失败：{updateInfo.error}
                </span>
              ) : updateInfo.hasUpdate && updateInfo.latestVersion ? (
                <span className="text-[var(--aw-kind-instructions-fg)]">
                  发现新版本 v{updateInfo.latestVersion}（当前 v
                  {updateInfo.currentVersion}）
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-[#10b981]">
                  <CheckCircleOutlined />
                  当前已是最新版本
                  {updateInfo.latestVersion
                    ? `（v${updateInfo.latestVersion}）`
                    : ''}
                </span>
              )
            ) : (
              <span className="text-[var(--aw-text-muted)]">
                尚未检查更新，点击下方按钮即可查询远程最新版本。
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              icon={<SyncOutlined spin={checking} />}
              loading={checking}
              onClick={() => void checkUpdate()}
            >
              检查更新
            </Button>
            {updateInfo?.hasUpdate && (
              <Button
                type="primary"
                icon={<CloudDownloadOutlined />}
                href={updateInfo.releaseUrl}
                target="_blank"
                rel="noreferrer"
              >
                查看更新
              </Button>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
