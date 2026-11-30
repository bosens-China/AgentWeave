import { useEffect, useState } from 'react'
import { Button, Segmented } from 'antd'
import {
  CheckCircleOutlined,
  CloudDownloadOutlined,
  DesktopOutlined,
  ExportOutlined,
  GithubOutlined,
  MoonOutlined,
  SunOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import type { UpdateCheckResult } from '@agentweave/protocol'
import { BrandLogo } from '../../components/brand-logo'
import type { ThemeMode } from '../../hooks/use-theme'
import { errorMessage, request } from '../../lib/api'

const REPO_URL = 'https://github.com/bosens-China/AgentWeave'

export function SettingsPage({
  themeMode,
  onThemeChange,
}: {
  themeMode: ThemeMode
  onThemeChange: (mode: ThemeMode) => void
}) {
  const [version, setVersion] = useState('')
  const [checking, setChecking] = useState(false)
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null)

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

  return (
    <div className="w-full flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <div className="px-1 text-xs font-medium text-[var(--aw-text-muted)]">
          外观
        </div>
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div>
              <div className="text-sm font-medium text-[var(--aw-text)]">
                主题模式
              </div>
              <div className="text-xs text-[var(--aw-text-muted)] mt-0.5">
                切换浅色、深色，或跟随系统外观自动切换
              </div>
            </div>
            <Segmented<ThemeMode>
              value={themeMode}
              onChange={onThemeChange}
              options={[
                {
                  value: 'light',
                  label: (
                    <span className="inline-flex items-center gap-1.5 px-1">
                      <SunOutlined />
                      <span>浅色</span>
                    </span>
                  ),
                },
                {
                  value: 'dark',
                  label: (
                    <span className="inline-flex items-center gap-1.5 px-1">
                      <MoonOutlined />
                      <span>深色</span>
                    </span>
                  ),
                },
                {
                  value: 'system',
                  label: (
                    <span className="inline-flex items-center gap-1.5 px-1">
                      <DesktopOutlined />
                      <span>跟随系统</span>
                    </span>
                  ),
                },
              ]}
            />
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <div className="px-1 text-xs font-medium text-[var(--aw-text-muted)]">
          关于 AgentWeave
        </div>
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
          <div className="flex items-start gap-4 px-5 py-5">
            <BrandLogo size={44} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="text-base font-semibold text-[var(--aw-text)]">
                  AgentWeave
                </span>
                {version && (
                  <span className="px-2 py-0.5 rounded-md bg-[var(--aw-subtle)] text-xs font-mono text-[var(--aw-text-secondary)]">
                    v{version}
                  </span>
                )}
              </div>
              <p className="m-0 mt-1.5 text-sm text-[var(--aw-text-secondary)] leading-relaxed">
                AgentWeave 是面向本机 AI Coding Agent
                的统一资源管理与同步工具，集中管理各平台的
                Skills、MCP、全局指令与插件，支持 CLI 与 Web
                界面双端协作，将资源安全、可控地分发到 Codex、Pi、Cursor、Claude
                Code、Antigravity 等多个 Agent。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-t border-t-solid border-t-[var(--aw-divider)] text-sm">
            <span className="inline-flex items-center gap-2 text-[var(--aw-text-secondary)]">
              <GithubOutlined />
              <span>GitHub 仓库</span>
            </span>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-sm font-mono text-[var(--aw-text)] hover:opacity-75 no-underline"
            >
              <span>bosens-China/AgentWeave</span>
              <ExportOutlined className="text-xs opacity-70" />
            </a>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-t border-t-solid border-t-[var(--aw-divider)] text-sm">
            <span className="text-[var(--aw-text-secondary)]">开源协议</span>
            <span className="text-[var(--aw-text)]">MIT License</span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-t border-t-solid border-t-[var(--aw-divider)] text-sm">
            <div className="flex flex-col gap-0.5">
              <span className="text-[var(--aw-text-secondary)]">版本更新</span>
              {updateInfo && (
                <span className="text-xs">
                  {updateInfo.error ? (
                    <span className="text-[#ef4444]">
                      检查失败：{updateInfo.error}
                    </span>
                  ) : updateInfo.hasUpdate && updateInfo.latestVersion ? (
                    <span className="text-[var(--aw-kind-instructions-fg)]">
                      发现新版本 v{updateInfo.latestVersion}（当前 v
                      {updateInfo.currentVersion}）
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[#10b981]">
                      <CheckCircleOutlined />
                      当前已是最新版本
                      {updateInfo.latestVersion
                        ? `（v${updateInfo.latestVersion}）`
                        : ''}
                    </span>
                  )}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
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
              <Button
                icon={<SyncOutlined spin={checking} />}
                loading={checking}
                onClick={() => void checkUpdate()}
              >
                检查更新
              </Button>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
