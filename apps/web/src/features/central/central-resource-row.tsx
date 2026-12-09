import { Checkbox, Tag, Tooltip } from 'antd'
import { GithubOutlined, RightOutlined } from '@ant-design/icons'
import type {
  Overview,
  Resource,
  Target,
  TargetSyncStatus,
  GithubSource,
} from '@agentweave/protocol'
import { KindIcon } from '../../components/shared'
import { resourceKey, sourceLabel } from '../../lib/api'
import { formatUpdatedAt } from '../import/selection/import-selection'
import { PlatformDots } from './platform-dots'

export function CentralResourceRow({
  resource,
  index,
  data,
  sourceByKey,
  activeSelected,
  supportedTargets,
  syncByTarget,
  selectMode,
  toggleKey,
  onOpen,
  detectedTargets,
  syncChecking,
  syncStatuses,
  onPreviewResource,
}: {
  resource: Resource
  index: number
  data: Overview
  sourceByKey: Map<string, GithubSource>
  activeSelected: string[]
  supportedTargets: Target[]
  syncByTarget: Map<string, TargetSyncStatus>
  selectMode: boolean
  toggleKey: (key: string) => void
  onOpen: (resource: Resource | null) => void
  detectedTargets: Target[]
  syncChecking: boolean
  syncStatuses: TargetSyncStatus[]
  onPreviewResource: (
    resource: Resource,
    plugin?: Resource,
    preselectTargetIds?: string[],
  ) => void
}) {
  const key = resourceKey(resource)
  const meta = data.resourceMeta[key]
  const updatedAt = data.resourceUpdatedAt?.[key]
  const source = sourceByKey.get(key)
  const checked = activeSelected.includes(key)
  const pluginProviders = [
    ...new Set(
      supportedTargets.flatMap(
        (target) => syncByTarget.get(target.id)?.providedByPlugin?.[key] ?? [],
      ),
    ),
  ]
  const pluginConflicts = [
    ...new Set(
      supportedTargets.flatMap(
        (target) => syncByTarget.get(target.id)?.pluginConflicts?.[key] ?? [],
      ),
    ),
  ]
  const subtitleParts = [
    meta?.description || (resource.name !== resource.id ? resource.id : ''),
    meta?.author,
    resource.components?.length ? `${resource.components.length} 项组件` : '',
    meta?.mcpEndpoint,
  ].filter(Boolean)

  return (
    <div
      key={key}
      onClick={() => (selectMode ? toggleKey(key) : onOpen(resource))}
      className={`flex flex-col lg:flex-row lg:items-center justify-between gap-2 lg:gap-4 px-4 py-3.5 cursor-pointer transition-colors hover:bg-[var(--aw-surface-hover)] ${
        index > 0 ? 'border-t border-t-solid border-t-[var(--aw-divider)]' : ''
      }`}
    >
      <div className="flex items-center gap-3.5 min-w-0 flex-1">
        {selectMode && (
          <Checkbox
            checked={checked}
            onClick={(event) => event.stopPropagation()}
            onChange={() => toggleKey(key)}
          />
        )}
        <KindIcon kind={resource.kind} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-medium text-[14px] text-[var(--aw-text)] truncate">
              {resource.name}
            </span>
            {meta?.version && (
              <span className="px-1.5 py-0.5 rounded bg-[var(--aw-subtle)] text-[11px] text-[var(--aw-text-muted)] font-mono shrink-0">
                {/^[vV]/.test(meta.version) ? meta.version : `v${meta.version}`}
              </span>
            )}
            {meta?.mcpTransport && (
              <span className="px-1.5 py-0.5 rounded bg-[var(--aw-subtle)] text-[11px] text-[var(--aw-text-muted)] shrink-0">
                {meta.mcpTransport}
              </span>
            )}
            {pluginConflicts.length > 0 ? (
              <Tooltip
                title={`与插件 ${pluginConflicts.join('、')} 版本不同，分发时默认保留现状`}
              >
                <Tag
                  variant="filled"
                  color="gold"
                  className="m-0! text-[11px] shrink-0"
                  tabIndex={0}
                >
                  插件冲突
                </Tag>
              </Tooltip>
            ) : (
              pluginProviders.length > 0 && (
                <Tooltip
                  title={`由插件 ${pluginProviders.join('、')} 提供，无需独立分发`}
                >
                  <Tag
                    variant="filled"
                    color="cyan"
                    className="m-0! text-[11px] shrink-0"
                    tabIndex={0}
                  >
                    插件提供
                  </Tag>
                </Tooltip>
              )
            )}
            {source && (
              <Tooltip title={source.url}>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--aw-subtle)] text-[11px] text-[var(--aw-text-muted)] shrink-0">
                  <GithubOutlined />
                  <span className="max-w-28 truncate">
                    {sourceLabel(source)}
                  </span>
                </span>
              </Tooltip>
            )}
          </div>
          {subtitleParts.length > 0 && (
            <div
              className="text-xs text-[var(--aw-text-muted)] mt-0.5 truncate"
              title={subtitleParts.join(' · ')}
            >
              {subtitleParts.join(' · ')}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 lg:gap-4">
        {updatedAt && (
          <span className="text-xs text-[var(--aw-text-muted)] tabular-nums whitespace-nowrap">
            {formatUpdatedAt(updatedAt)}
          </span>
        )}
        <PlatformDots
          resource={resource}
          targets={detectedTargets}
          syncByTarget={syncByTarget}
          syncChecking={syncChecking}
          hasSyncStatuses={syncStatuses.length > 0}
          onPickTarget={(targetId) =>
            onPreviewResource(
              resource,
              undefined,
              targetId ? [targetId] : undefined,
            )
          }
        />
        {!selectMode && (
          <RightOutlined className="text-xs text-[var(--aw-text-muted)] opacity-60" />
        )}
      </div>
    </div>
  )
}
