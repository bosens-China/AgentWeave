import { expect, test } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { SyncTargetPicker } from '../dialog/sync-target-picker'
import type { Target, TargetSyncStatus } from '@agentweave/protocol'
import {
  canSelectTarget,
  summarizeTargetStatus,
  type SyncRequest,
} from '../sync-shared'

const target: Target = { id: 'pi', name: 'Pi', detected: true, kinds: ['mcp'] }
const scope: SyncRequest = { kinds: ['mcp'], mode: 'reconcile' }
const status: TargetSyncStatus = {
  targetId: 'pi',
  statuses: { 'mcp:a': 'synced' },
  extras: [],
}

test('only disables known aligned targets during reconcile', () => {
  expect(
    canSelectTarget(scope, summarizeTargetStatus(target, scope, status)),
  ).toBe(false)
  expect(
    canSelectTarget(
      { ...scope, mode: 'selected', keys: ['mcp:a'] },
      summarizeTargetStatus(target, scope, status),
    ),
  ).toBe(true)
  expect(canSelectTarget(scope, summarizeTargetStatus(target, scope))).toBe(
    true,
  )
  expect(
    canSelectTarget(
      scope,
      summarizeTargetStatus(target, scope, {
        ...status,
        statuses: { 'mcp:a': 'partial' },
      }),
    ),
  ).toBe(true)
  expect(
    canSelectTarget(
      scope,
      summarizeTargetStatus(target, scope, {
        ...status,
        statuses: { 'mcp:a': 'error' },
      }),
    ),
  ).toBe(true)
  const extra = {
    action: 'delete' as const,
    kind: 'mcp' as const,
    key: 'mcp:extra',
    name: 'extra',
    path: '/config',
  }
  const summary = summarizeTargetStatus(target, scope, {
    ...status,
    extras: [extra],
  })
  expect(summary.extras).toBe(1)
  expect(canSelectTarget(scope, summary)).toBe(true)
  expect(
    summarizeTargetStatus(
      target,
      { kinds: ['skill'], mode: 'reconcile' },
      { ...status, extras: [extra] },
    ).extras,
  ).toBe(0)
})

test('aligned platforms render without a checkbox or selection button', () => {
  const markup = renderToStaticMarkup(
    <SyncTargetPicker
      scope={scope}
      eligible={[target, { ...target, id: 'cursor', name: 'Cursor' }]}
      summaries={
        new Map([
          ['pi', summarizeTargetStatus(target, scope, status)],
          [
            'cursor',
            summarizeTargetStatus(target, scope, {
              ...status,
              statuses: { 'mcp:a': 'error', 'mcp:b': 'missing' },
            }),
          ],
        ])
      }
      selectedIds={[]}
      disabled={false}
      onChange={() => {}}
    />,
  )
  expect(markup).toContain('已一致')
  expect(markup.match(/type="checkbox"/g)).toHaveLength(1)
  expect(markup).not.toContain('存在无法分发')
  expect(markup).toContain('1 项待处理')
  expect(markup).not.toContain('2 项待处理')
})
