import { Alert, Collapse, Tag, Tooltip } from 'antd'
import type {
  LocalRisk,
  ResourceKind,
  SyncChange,
  SyncNotice,
  SyncPlan,
} from '@agentweave/protocol'
import { KindTag } from '../../components/shared'

const riskInfo: Record<
  LocalRisk,
  { label: string; color: string; hint: string }
> = {
  'local-only': {
    label: '仅本地存在',
    color: 'red',
    hint: '中央仓库中没有这一项，分发后将删除本地内容。',
  },
  'local-modified': {
    label: '本地已修改',
    color: 'orange',
    hint: '本地内容自上次同步后已修改，分发后将被覆盖或删除。',
  },
  'both-modified': {
    label: '双方均已修改',
    color: 'volcano',
    hint: '本地与中央仓库都已修改，分发将以中央版本为准。',
  },
  unverified: {
    label: '来源待核实',
    color: 'gold',
    hint: '无法确认本地内容是否已入库，请核对路径后再继续。',
  },
}

const managementInfo: Record<
  Extract<SyncNotice, { reason: 'protected' }>['management'],
  string
> = {
  builtin: '平台内置内容，由平台维护',
  account: '由账号同步管理，请在平台内修改',
  'unverified-bundle': '随附清单无法核实，保守保留',
}

const retainedInfo = {
  'local-differs': '本地独立副本与插件版本不同，已保留',
  shared: '仍被其他平台读取，已保留',
  'plugin-conflict': '与插件版本冲突，已保留',
} as const

export function RiskTag({ risk }: { risk?: LocalRisk }) {
  if (!risk) return null
  const info = riskInfo[risk]
  return (
    <Tooltip title={info.hint}>
      <Tag
        variant="filled"
        color={info.color}
        className="m-0! text-xs"
        tabIndex={0}
      >
        {info.label}
      </Tag>
    </Tooltip>
  )
}

export function ChangeFlags({ change }: { change: SyncChange }) {
  const affected = change.affectedTargets ?? []
  if (
    !change.localRisk &&
    change.detail !== 'unregister' &&
    affected.length === 0
  )
    return null
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {change.detail === 'unregister' && (
        <Tooltip title="仅从平台配置中取消加载注册，不删除本地文件">
          <Tag variant="filled" className="m-0! text-xs" tabIndex={0}>
            取消注册
          </Tag>
        </Tooltip>
      )}
      <RiskTag risk={change.localRisk} />
      {affected.length > 0 && (
        <Tooltip title={`该位置同时被 ${affected.join('、')} 读取`}>
          <Tag
            variant="filled"
            color="blue"
            className="m-0! text-xs"
            tabIndex={0}
          >
            影响 {affected.length} 个平台
          </Tag>
        </Tooltip>
      )}
    </div>
  )
}

/**
 * 覆盖/删除前的轻量风险提醒：本地未入库的新增与修改会在这里逐项列出。
 */
export function PlanRisks({
  plan,
  kind,
}: {
  plan: SyncPlan
  kind?: ResourceKind
}) {
  const risky = plan.changes.filter(
    (change) => change.localRisk && (!kind || change.kind === kind),
  )
  if (!risky.length) return null
  const counts = new Map<LocalRisk, number>()
  for (const { localRisk } of risky)
    if (localRisk) counts.set(localRisk, (counts.get(localRisk) ?? 0) + 1)
  return (
    <Alert
      type="warning"
      showIcon
      title={`${risky.length} 项本地内容可能在本次分发中被覆盖或删除`}
      description={
        <div className="flex flex-col gap-1.5">
          <div className="text-xs">
            {[...counts]
              .map(([risk, count]) => `${riskInfo[risk].label} ${count}`)
              .join(' · ')}
          </div>
          <ul className="m-0 pl-4 flex flex-col gap-1 text-xs">
            {risky.slice(0, 5).map((change) => (
              <li key={`${change.kind}:${change.key}:${change.path}`}>
                <span className="font-medium">{change.name}</span>
                <RiskTag risk={change.localRisk} />
                <div className="font-mono text-[var(--aw-text-muted)] wrap-anywhere">
                  {change.path}
                </div>
              </li>
            ))}
            {risky.length > 5 && <li>其余 {risky.length - 5} 项…</li>}
          </ul>
          <div className="text-xs text-[var(--aw-text-muted)]">
            如需保留这些内容，请先到「本机发现」导入后再分发。
          </div>
        </div>
      }
    />
  )
}

function NoticeRow({ notice }: { notice: SyncNotice }) {
  const description =
    notice.reason === 'protected'
      ? managementInfo[notice.management]
      : notice.reason === 'pluginConflict'
        ? `与插件 ${notice.plugins.join('、')} 版本不同，默认由插件提供`
        : `由插件 ${notice.plugins.join('、')} 提供，跳过独立分发`
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <div className="min-w-0 flex items-center gap-2 flex-wrap">
        <KindTag kind={notice.kind} />
        <span className="text-sm text-[var(--aw-text)] truncate">
          {notice.name}
        </span>
        {notice.retained && (
          <Tag variant="filled" className="m-0! text-xs">
            {retainedInfo[notice.retained]}
          </Tag>
        )}
        <RiskTag risk={notice.localRisk} />
      </div>
      <div className="shrink-0 max-w-[55%] text-right text-xs text-[var(--aw-text-muted)]">
        {description}
        {notice.path && (
          <div className="font-mono wrap-anywhere">{notice.path}</div>
        )}
      </div>
    </div>
  )
}

/**
 * 非写入类说明：受保护内容、由插件提供而跳过的资源、与插件冲突的资源。
 */
export function PlanNotices({
  notices,
  kind,
}: {
  notices?: SyncNotice[]
  kind?: ResourceKind
}) {
  const scoped = notices?.filter((notice) => !kind || notice.kind === kind)
  const groups = [
    {
      key: 'protected',
      label: '受保护（不会清理）',
      items: scoped?.filter((notice) => notice.reason === 'protected') ?? [],
    },
    {
      key: 'providedByPlugin',
      label: '由插件提供（跳过独立分发）',
      items:
        scoped?.filter((notice) => notice.reason === 'providedByPlugin') ?? [],
    },
    {
      key: 'pluginConflict',
      label: '与插件冲突（默认插件优先）',
      items:
        scoped?.filter((notice) => notice.reason === 'pluginConflict') ?? [],
    },
  ].filter((group) => group.items.length > 0)
  if (!groups.length) return null
  return (
    <Collapse
      size="small"
      items={groups.map((group) => ({
        key: group.key,
        label: `${group.label}（${group.items.length}）`,
        children: (
          <div className="flex flex-col divide-y divide-solid divide-[var(--aw-divider)]">
            {group.items.map((notice) => (
              <NoticeRow
                key={`${notice.reason}:${notice.key}:${notice.path ?? ''}`}
                notice={notice}
              />
            ))}
          </div>
        ),
      }))}
    />
  )
}

export function ReconcileHint({ kinds }: { kinds: string[] }) {
  return (
    <Alert
      type="info"
      showIcon
      title="本次为对齐分发"
      description={`将对齐${kinds.join('、')}：新增缺失项、覆盖有差异的项，并删除目标中不在中央仓库的多余项。平台内置与受保护内容会保留。`}
    />
  )
}
