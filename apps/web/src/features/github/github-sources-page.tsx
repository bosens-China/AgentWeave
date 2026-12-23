import { useNavigate } from '@tanstack/react-router'
import { Button, Empty, Segmented, Spin } from 'antd'
import {
  CloudDownloadOutlined,
  GithubOutlined,
  PlusOutlined,
  ScanOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import type { GithubStatus, Overview } from '@agentweave/protocol'
import { PageFailure } from '../../components/shared'
import { sourceLabel } from '../../lib/api'
import { useGithubUpdate } from './use-github-update'

export function GithubSourcesPage({
  data,
  githubStatus,
  githubChecking,
  githubError,
  onCheckGithub,
  onAddGithub,
  onChanged,
}: {
  data: Overview
  githubStatus: GithubStatus[]
  githubChecking: boolean
  githubError: string
  onCheckGithub: () => void
  onAddGithub: () => void
  onChanged: () => void | Promise<void>
}) {
  const navigate = useNavigate()
  const { previewingSource, previewGithubUpdate, updateModal } =
    useGithubUpdate(onChanged)
  const statusById = new Map(githubStatus.map((row) => [row.id, row]))

  return (
    <div className="w-full flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented<'local' | 'github'>
          value="github"
          onChange={(tab) => {
            if (tab === 'local') void navigate({ to: '/local' })
          }}
          options={[
            {
              value: 'local',
              label: (
                <span className="inline-flex items-center gap-1.5 px-1">
                  <ScanOutlined />
                  <span>本机发现</span>
                </span>
              ),
            },
            {
              value: 'github',
              label: (
                <span className="inline-flex items-center gap-1.5 px-1">
                  <GithubOutlined />
                  <span>GitHub 来源</span>
                </span>
              ),
            },
          ]}
        />
        <div className="flex items-center gap-2">
          {data.sources.length > 0 && (
            <Button
              icon={<SyncOutlined spin={githubChecking} />}
              disabled={githubChecking}
              onClick={onCheckGithub}
            >
              检查更新
            </Button>
          )}
          <Button type="primary" icon={<PlusOutlined />} onClick={onAddGithub}>
            添加 GitHub 仓库
          </Button>
        </div>
      </div>

      {githubError && data.sources.length > 0 && (
        <PageFailure
          title="无法检查 GitHub 更新"
          error={githubError}
          onRetry={onCheckGithub}
        />
      )}

      {data.sources.length === 0 ? (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] py-14 px-6">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="还没有添加 GitHub 来源"
          />
        </div>
      ) : (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
          {data.sources.map((source, index) => {
            const result = statusById.get(source.id)
            const status =
              result?.revision === source.revision ? result : undefined
            const hasUpdate = status?.status === 'update'
            const hasError = status?.status === 'error'
            return (
              <div
                key={source.id}
                className={`flex items-center justify-between gap-4 px-4 py-3.5 ${
                  index > 0
                    ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                    : ''
                }`}
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <span className="grid place-items-center size-9 rounded-lg bg-[var(--aw-subtle)] text-[var(--aw-text)] text-base shrink-0">
                    <GithubOutlined />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-sm text-[var(--aw-text)] truncate">
                        {sourceLabel(source)}
                      </span>
                      {source.sourceMode === 'release' && (
                        <span className="px-1.5 py-0.5 rounded bg-purple-500/10 text-[11px] text-purple-600 dark:text-purple-400 shrink-0">
                          Release{source.ref ? ` · ${source.ref}` : ''}
                        </span>
                      )}
                      {source.sourceMode !== 'release' && source.ref && (
                        <span className="px-1.5 py-0.5 rounded bg-blue-500/10 text-[11px] text-blue-600 dark:text-blue-400 shrink-0">
                          {source.ref}
                        </span>
                      )}
                      <span className="px-1.5 py-0.5 rounded bg-[var(--aw-subtle)] text-[11px] font-mono text-[var(--aw-text-muted)] shrink-0">
                        {source.revision.startsWith('release:')
                          ? source.revision.slice('release:'.length, 24)
                          : source.revision.slice(0, 8)}
                      </span>
                    </div>
                    <div className="text-xs text-[var(--aw-text-muted)] mt-0.5 truncate">
                      {source.keys.length} 项关联资源 · {source.url}
                      {source.asset ? ` · ${source.asset}` : ''}
                      {source.subPath ? ` · /${source.subPath}` : ''}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  {githubChecking ? (
                    <Spin size="small" />
                  ) : hasError ? (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#ef4444]">
                      <span className="size-1.5 rounded-full bg-[#ef4444]" />
                      检查失败
                    </span>
                  ) : hasUpdate ? (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#d97706]">
                      <span className="size-1.5 rounded-full bg-[#f59e0b]" />
                      有更新
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[var(--aw-text-muted)]">
                      <span className="size-1.5 rounded-full bg-[#10b981]" />
                      已是最新
                    </span>
                  )}
                  <Button
                    type={hasUpdate ? 'primary' : 'default'}
                    icon={<CloudDownloadOutlined />}
                    loading={previewingSource === source.id}
                    onClick={() => void previewGithubUpdate(source)}
                  >
                    更新
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}
      {updateModal}
    </div>
  )
}
