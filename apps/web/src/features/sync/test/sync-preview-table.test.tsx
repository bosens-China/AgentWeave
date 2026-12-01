import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { SyncPlan } from '@agentweave/protocol'
import { SyncPreviewTable } from '../sync-preview-table'

test('shows changes, retained resources, plugin results and errors together', () => {
  const plan: SyncPlan = {
    revision: '1',
    affectedTargets: ['pi', 'cursor'],
    warnings: ['缺少环境变量'],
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
    '平台内置',
    '不支持 hooks',
    '缺少环境变量',
    '同时影响',
    '无法读取',
  ])
    expect(html).toContain(value)
  expect(html).toMatch(/重\s*试/)
})
