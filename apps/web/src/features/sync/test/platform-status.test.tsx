import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { Overview, Target, TargetSyncStatus } from '@agentweave/protocol'
import { AppSidebar } from '../../../components/app-sidebar'
import { AgentDetailPage } from '../agent/agent-detail-page'
import { PlatformsPage } from '../platforms-page'

const target: Target = {
  id: 'pi',
  name: 'Pi',
  detected: true,
  kinds: ['plugin'],
}
const data: Overview = {
  targets: [target],
  resources: [{ kind: 'plugin', id: 'sample', name: 'sample' }],
  initialized: true,
  workspacePath: '',
  profiles: [],
  resourceRevisions: {},
  resourceMeta: {},
  sources: [],
  drift: [],
  mcpProtocolBaseline: '',
}
const noop = () => undefined
function detail(
  checking: boolean,
  syncError: string,
  targetStatus?: TargetSyncStatus,
) {
  return renderToStaticMarkup(
    <AgentDetailPage
      target={target}
      data={data}
      targetStatus={targetStatus}
      checking={checking}
      syncError={syncError}
      onPreview={noop}
      onRetrySync={noop}
    />,
  )
}

test('first checks and failed checks have no pending counts or distribution buttons', () => {
  const loading = detail(true, '')
  const failed = detail(false, '请求失败')
  expect(loading).toContain('正在检查 Pi')
  expect(failed).toContain('请求失败')
  for (const markup of [
    loading,
    failed,
    detail(true, '', { targetId: 'pi', statuses: {} }),
    detail(false, '', { targetId: 'pi', statuses: {}, error: '平台失败' }),
  ]) {
    expect(markup).not.toMatch(/未安装|项待同步|待处理 \(|已全部对齐|>分发</)
  }
})

test('an undeliverable resource is separate from pending changes', () => {
  const status: TargetSyncStatus = {
    targetId: 'pi',
    statuses: { 'plugin:sample': 'error' },
  }
  const sidebar = renderToStaticMarkup(
    <AppSidebar
      data={data}
      route={{ section: 'agent', targetId: 'pi' }}
      githubStatus={[]}
      onNavigate={noop}
    />,
  )
  expect(sidebar).toContain('插件')
  expect(sidebar).toContain('Skills &amp; MCP')
  expect(sidebar).toContain('全局规则')
  expect(sidebar).toContain('发现与导入')
  expect(sidebar).toContain('平台')
  expect(sidebar).toContain('设置')
  expect(detail(false, '', status)).toContain('待处理 (0)')
  expect(detail(false, '', status)).toContain('无法分发 (1)')
})

test('a partial delivery shows component reasons and no write action', () => {
  const markup = detail(false, '', {
    targetId: 'pi',
    statuses: { 'plugin:sample': 'partial' },
    details: {
      'plugin:sample': {
        componentIssues: [
          { key: 'hooks', name: 'hooks', reason: '目标缺少对应的组件适配' },
        ],
      },
    },
  })
  expect(markup).toContain('待处理 (0)')
  expect(markup).toContain('部分交付 (1)')
  expect(markup).toContain('hooks · 目标缺少对应的组件适配')
  expect(markup).not.toMatch(/已全部对齐|分发将覆盖|>分发</)
})

test('platform overview card excludes global instructions from pending count and distinguishes protected unmanaged plugins', () => {
  const multiTarget: Target = {
    id: 'codex',
    name: 'Codex',
    builtin: true,
    detected: true,
    pluginSupport: 'full',
    kinds: ['plugin', 'skill', 'mcp', 'instructions'],
  }
  const overview: Overview = {
    ...data,
    targets: [multiTarget],
    resources: [
      { kind: 'plugin', id: 'ponytail', name: 'ponytail' },
      { kind: 'skill', id: 'alpha', name: 'alpha' },
      { kind: 'instructions', id: 'agents', name: 'AGENTS.md' },
    ],
  }
  const syncStatus: TargetSyncStatus = {
    targetId: 'codex',
    statuses: {
      'plugin:ponytail': 'error',
      'skill:alpha': 'missing',
      'instructions:agents': 'outdated',
    },
    protected: [
      {
        kind: 'plugin',
        key: 'plugin:ponytail',
        name: 'ponytail',
        path: '/codex/plugins/ponytail',
        reason: 'protected',
        management: 'unverified-bundle',
      },
    ],
  }
  const markup = renderToStaticMarkup(
    <PlatformsPage
      data={overview}
      syncStatuses={[syncStatus]}
      syncError=""
      onRetrySync={noop}
      onPreviewSync={noop}
      onChanged={async () => undefined}
    />,
  )
  expect(markup).toContain('1 项待同步')
  expect(markup).toContain('1 项需确认覆盖')
  expect(markup).not.toContain('2 项待同步')
  expect(markup).not.toContain('状态异常')
})
