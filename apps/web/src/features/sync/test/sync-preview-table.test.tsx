import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { SyncPlan } from '@agentweave/protocol'
import { SyncPreviewTable } from '../dialog/sync-preview-table'

test('shows actionable changes, skips, warnings and errors while hiding retained and builtin items', () => {
  const plan: SyncPlan = {
    revision: '1',
    affectedTargets: ['pi', 'cursor'],
    warnings: ['缺少环境变量', 'browser 是平台内置插件，本次保留'],
    changes: [
      {
        action: 'delete',
        detail: 'unregister',
        kind: 'mcp',
        key: 'mcp:old',
        name: 'old',
        path: '/old',
        localRisk: 'local-modified',
      },
    ],
    notices: [
      {
        kind: 'skill',
        key: 'skill:kept',
        name: 'kept',
        reason: 'protected',
        management: 'builtin',
      },
    ],
    deliveries: [
      {
        key: 'plugin:browser',
        name: 'browser',
        method: 'protected',
        status: 'synced',
        items: [{ key: 'package', result: 'skip', reason: '平台内置' }],
      },
      {
        key: 'plugin:p',
        name: 'p',
        method: 'components',
        status: 'partial',
        items: [{ key: 'hooks', result: 'skip', reason: '不支持 hooks' }],
      },
    ],
  }
  const html = renderToStaticMarkup(
    <SyncPreviewTable
      previews={[
        { targetId: 'pi', targetName: 'Pi', plan },
        { targetId: 'cursor', targetName: 'Cursor', error: '无法读取' },
      ]}
      nameOf={(id) => id}
      onRetry={() => {}}
    />,
  )
  for (const value of [
    'Pi',
    '取消注册',
    'old',
    '本地已修改',
    '不支持 hooks',
    '缺少环境变量',
    '同时影响',
    '无法读取',
  ])
    expect(html).toContain(value)
  for (const hidden of ['保留', '平台内置', 'kept', 'browser'])
    expect(html).not.toContain(hidden)
  expect(html).toMatch(/重\s*试/)
})

test('renders managed instruction block updates distinctly from full file overwrites', () => {
  const plan: SyncPlan = {
    revision: '2',
    affectedTargets: ['codex'],
    warnings: [],
    changes: [
      {
        action: 'overwrite',
        detail: 'update-block',
        kind: 'instructions',
        key: 'instructions:agents',
        name: 'AGENTS.md',
        path: '~/.codex/AGENTS.md',
      },
    ],
    notices: [],
    deliveries: [],
  }
  const html = renderToStaticMarkup(
    <SyncPreviewTable
      previews={[{ targetId: 'codex', targetName: 'Codex', plan }]}
      nameOf={(id) => id}
      onRetry={() => {}}
    />,
  )
  expect(html).toContain('更新受管块')
  expect(html).toContain('仅更新 AgentWeave 受管块，保留区块外原有内容')
  expect(html).not.toContain('>覆盖<')
})
