import { useState } from 'react'
import {
  Button,
  Checkbox,
  Modal,
  Empty,
  Segmented,
  Spin,
  Tag,
  Tooltip,
} from 'antd'
import { CheckCircleOutlined, SendOutlined } from '@ant-design/icons'
import type {
  Overview,
  ResourceKind,
  Target,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { KindIcon, KindTag, PageFailure } from '../../components/shared'
import { centralKindOptions } from '../../lib/resource-kinds'
import { transportNames, type SyncRequest } from './sync-shared'
import { StatusBadge } from './status-badge'

import { useAgentResources, type StatusTab } from './use-agent-resources'
import { useAgentProfile } from './use-agent-profile'

export function AgentDetailPage({
  target,
  data,
  targetStatus,
  checking,
  syncError,
  onRetrySync,
  onPreview,
}: {
  target: Target | null
  data: Overview
  targetStatus?: TargetSyncStatus
  checking: boolean
  syncError: string
  onRetrySync: () => void
  onPreview: (scope: SyncRequest) => void
}) {
  const { profile, setProfile, savingProfile, saveProfile } =
    useAgentProfile(target)
  const [statusTab, setStatusTab] = useState<StatusTab>('all')
  const [kindFilter, setKindFilter] = useState<ResourceKind | 'all'>('all')

  const {
    items,
    hasCompleteStatus,
    pendingItems,
    scopedPending,
    syncedCount,
    partialCount,
    errorCount,
    extras,
    protectedItems,
    providedMap,
    conflictMap,
    reconcileKinds,
    needsReconcile,
    visible,
  } = useAgentResources({ target, data, targetStatus, kindFilter, statusTab })

  if (!target) {
    return (
      <div className="w-full rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] py-16">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="未检测到已安装的 Agent"
        />
      </div>
    )
  }

  if (targetStatus?.error || (!hasCompleteStatus && syncError))
    return (
      <PageFailure
        title="无法检查平台同步状态"
        error={targetStatus?.error || syncError}
        onRetry={onRetrySync}
      />
    )
  if (!targetStatus || !hasCompleteStatus)
    return (
      <div
        role="status"
        className="flex items-center gap-2 py-16 justify-center text-sm"
      >
        <Spin spinning={checking} />
        {checking ? `正在检查 ${target.name} 同步状态…` : '等待平台检查结果'}
      </div>
    )

  const supportedKindOptions = centralKindOptions.filter(({ value }) =>
    (target.deliveryKinds ?? target.kinds).includes(value),
  )

  return (
    <div className="w-full flex flex-col gap-5 lg:flex-1 lg:min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented<StatusTab>
            value={statusTab}
            onChange={setStatusTab}
            options={[
              { label: `待处理 (${pendingItems.length})`, value: 'pending' },
              ...(errorCount
                ? [
                    {
                      label: `无法分发 (${errorCount})`,
                      value: 'error' as const,
                    },
                  ]
                : []),
              { label: `已同步 (${syncedCount})`, value: 'synced' },
              ...(partialCount
                ? [
                    {
                      label: `部分交付 (${partialCount})`,
                      value: 'partial' as const,
                    },
                  ]
                : []),
              { label: `全部 (${items.length})`, value: 'all' },
            ]}
          />
          {supportedKindOptions.length > 1 && (
            <Segmented<ResourceKind | 'all'>
              value={kindFilter}
              onChange={setKindFilter}
              options={[
                { label: '全部分类', value: 'all' },
                ...supportedKindOptions,
              ]}
            />
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() =>
              setProfile(
                data.profiles.find((p) => p.targetId === target.id)?.kinds ??
                  [],
              )
            }
          >
            启动检查范围
          </Button>
          <Modal
            open={profile !== null}
            title={target.name + ' 的启动检查范围'}
            okText="保存"
            onOk={saveProfile}
            confirmLoading={savingProfile}
            onCancel={() => {
              if (!savingProfile) setProfile(null)
            }}
          >
            {targetStatus?.drift && (
              <p>
                {targetStatus.drift.revision
                  ? '当前检查范围内有 ' +
                    targetStatus.drift.changes.length +
                    ' 项文件变更。'
                  : targetStatus.drift.warnings.join('、')}
              </p>
            )}
            <p>
              选择启动时检查的资源类型。取消全部选择即可关闭该平台的启动检查。
            </p>
            <Checkbox.Group<ResourceKind>
              disabled={savingProfile}
              options={supportedKindOptions}
              value={profile ?? []}
              onChange={setProfile}
            />
          </Modal>
          <Button
            type="primary"
            icon={<SendOutlined />}
            disabled={!needsReconcile}
            onClick={() =>
              onPreview({
                kinds: reconcileKinds,
                mode: 'reconcile',
                preselectTargetIds: [target.id],
              })
            }
          >
            {needsReconcile
              ? `对齐到 ${target.name}（${scopedPending.length} 项待同步${extras.length ? ` · ${extras.length} 项多余` : ''}）`
              : errorCount
                ? '存在无法分发的资源'
                : partialCount
                  ? '没有待写入的变更'
                  : `${target.name} 已全部对齐`}
          </Button>
        </div>
      </div>

      {(extras.length > 0 || protectedItems.length > 0) && (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
          {extras.length > 0 && (
            <div className="flex items-start justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <div className="text-sm font-medium text-[var(--aw-text)]">
                  多余项 {extras.length}
                </div>
                <div className="text-xs text-[var(--aw-text-muted)] mt-0.5">
                  不在中央仓库中，对齐时会删除或取消注册
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {extras.slice(0, 4).map((change) => (
                    <Tooltip
                      key={`${change.kind}:${change.key}:${change.path}`}
                      title={
                        change.detail === 'unregister'
                          ? `${change.path}（仅取消注册）`
                          : change.path
                      }
                    >
                      <span className="inline-flex items-center gap-1 rounded-md bg-[var(--aw-subtle)] px-1.5 py-0.5 text-xs text-[var(--aw-text-secondary)]">
                        <KindTag kind={change.kind} />
                        <span className="max-w-40 truncate">{change.name}</span>
                      </span>
                    </Tooltip>
                  ))}
                  {extras.length > 4 && (
                    <span className="text-xs text-[var(--aw-text-muted)]">
                      等 {extras.length} 项
                    </span>
                  )}
                </div>
              </div>
              <Button
                onClick={() =>
                  onPreview({
                    kinds: [...new Set(extras.map(({ kind }) => kind))],
                    mode: 'reconcile',
                    preselectTargetIds: [target.id],
                  })
                }
              >
                预览清理
              </Button>
            </div>
          )}
          {protectedItems.length > 0 && (
            <div
              className={`px-4 py-3 text-xs text-[var(--aw-text-muted)] ${extras.length ? 'border-t border-t-solid border-t-[var(--aw-divider)]' : ''}`}
            >
              受保护 {protectedItems.length}{' '}
              项（平台内置或账号托管，不会被清理）：
              {protectedItems
                .slice(0, 3)
                .map(({ name }) => name)
                .join('、')}
              {protectedItems.length > 3 ? ' 等' : ''}
            </div>
          )}
        </div>
      )}

      {visible.length === 0 ? (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] py-14 px-6">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              statusTab === 'pending' && items.length > 0 ? (
                <span className="inline-flex items-center gap-1.5 text-[#10b981]">
                  <CheckCircleOutlined />
                  当前分类没有待处理项
                </span>
              ) : (
                '当前筛选条件下暂无资源'
              )
            }
          />
        </div>
      ) : (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] lg:flex-1 lg:min-h-0 lg:overflow-y-auto">
          {visible.map(({ resource, key, status }, index) => {
            const meta = data.resourceMeta[key]
            return (
              <div
                key={key}
                className={`flex items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-[var(--aw-surface-hover)] ${
                  index > 0
                    ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                    : ''
                }`}
              >
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  <KindIcon kind={resource.kind} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm text-[var(--aw-text)] truncate">
                        {resource.name}
                      </span>
                      <KindTag kind={resource.kind} />
                      {conflictMap[key]?.length ? (
                        <Tooltip
                          title={`与插件 ${conflictMap[key].join('、')} 版本不同，分发时默认保留现状`}
                        >
                          <Tag
                            variant="filled"
                            color="gold"
                            className="m-0! text-xs shrink-0"
                            tabIndex={0}
                          >
                            插件冲突
                          </Tag>
                        </Tooltip>
                      ) : (
                        providedMap[key]?.length > 0 && (
                          <Tooltip
                            title={`由插件 ${providedMap[key].join('、')} 提供，无需独立分发`}
                          >
                            <Tag
                              variant="filled"
                              color="cyan"
                              className="m-0! text-xs shrink-0"
                              tabIndex={0}
                            >
                              插件提供
                            </Tag>
                          </Tooltip>
                        )
                      )}
                    </div>
                    {resource.kind === 'mcp' &&
                      status === 'error' &&
                      targetStatus?.errors?.[key] && (
                        <div className="mt-1 text-xs text-[var(--aw-text-secondary)] wrap-anywhere">
                          {targetStatus.errors[key]}
                        </div>
                      )}
                    {targetStatus.details?.[key]?.componentIssues?.map(
                      (issue) => (
                        <div
                          key={issue.key}
                          className="mt-1 text-xs text-[var(--aw-text-secondary)] wrap-anywhere"
                        >
                          {issue.name} · {issue.reason}
                        </div>
                      ),
                    )}
                    {meta?.description && (
                      <div
                        className="text-xs text-[var(--aw-text-muted)] mt-0.5 truncate"
                        title={meta.description}
                      >
                        {meta.description}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-4 shrink-0">
                  <StatusBadge
                    status={status}
                    itemKey={key}
                    targetStatus={targetStatus}
                  />
                  {(status === 'missing' || status === 'outdated') && (
                    <Button
                      icon={<SendOutlined />}
                      onClick={() =>
                        onPreview({
                          kinds: [resource.kind],
                          mode: 'selected',
                          keys: [key],
                          preselectTargetIds: [target.id],
                        })
                      }
                    >
                      分发
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {(target.mcpTransports || target.instructionsPaths) && (
        <section className="flex flex-col gap-2">
          <div className="px-1 text-xs font-medium text-[var(--aw-text-muted)]">
            平台能力
          </div>
          <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
            {target.mcpTransports && (
              <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                <span className="text-[var(--aw-text-secondary)]">
                  MCP 连接方式
                </span>
                <Tooltip title={`MCP 协议基准版本 ${data.mcpProtocolBaseline}`}>
                  <span className="text-[var(--aw-text)]">
                    {target.mcpTransports
                      .map((transport) => transportNames[transport])
                      .join('、')}
                  </span>
                </Tooltip>
              </div>
            )}
            {target.instructionsPaths && (
              <div
                className={`flex items-start justify-between gap-4 px-4 py-3 text-sm ${
                  target.mcpTransports
                    ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                    : ''
                }`}
              >
                <span className="text-[var(--aw-text-secondary)] shrink-0">
                  全局指令路径
                </span>
                <div className="flex flex-col items-end gap-1 min-w-0">
                  {target.instructionsPaths.map((path) => (
                    <span
                      key={path}
                      className="text-xs font-mono text-[var(--aw-text-secondary)] wrap-anywhere text-right"
                    >
                      {path}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
