/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from 'antd'
import { afterEach, expect, it, vi } from 'vitest'
import type { TargetSyncStatus } from '@agentweave/protocol'
import { GlobalInstructionsPage } from '../features/instructions/global-instructions-page'

const request = vi.hoisted(() => vi.fn())
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  request,
}))
const resource = {
  kind: 'instructions',
  id: 'team',
  name: 'AGENTS.md',
  text: 'Original',
}
const context = {
  data: {
    resources: [resource],
    resourceRevisions: { 'instructions:team': 'v1' } as Record<string, string>,
    targets: [
      { id: 'codex', name: 'Codex', detected: true, kinds: ['instructions'] },
    ],
  },
  syncStatuses: [] as TargetSyncStatus[],
  load: vi.fn(),
  previewSync: vi.fn(),
}
vi.mock('../lib/app-context', () => ({ useAppContext: () => context }))

afterEach(() => {
  vi.unstubAllGlobals()
  request.mockReset()
})

it.each(['edit', 'pull'])(
  'keeps the original revision after %s and a workspace refresh',
  async (mode) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn()
        unobserve = vi.fn()
        disconnect = vi.fn()
      },
    )
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const render = () =>
      act(async () =>
        root.render(
          <App>
            <GlobalInstructionsPage />
          </App>,
        ),
      )
    function button(label: string) {
      const element = [...container.querySelectorAll('button')].find(
        (b) => b.textContent.replace(/\s/g, '') === label,
      )
      if (!element) throw new Error('Missing button: ' + label)
      return element
    }
    const original = {
      ...context.data,
      resources: [resource],
      resourceRevisions: { 'instructions:team': 'v1' },
    }
    context.data = original
    try {
      await render()
      if (mode === 'edit') {
        const input = container.querySelector('textarea')!
        await act(async () => {
          Object.getOwnPropertyDescriptor(
            HTMLTextAreaElement.prototype,
            'value',
          )!.set!.call(input, 'Draft')
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
      } else {
        request.mockResolvedValueOnce({
          content: 'Draft',
          rawContent: 'Draft',
          managed: true,
        })
        await act(async () => button('从其他Agent导入').click())
        const menuItem = [
          ...document.body.querySelectorAll('[role="menuitem"]'),
        ].find((item) => item.textContent?.includes('Codex')) as
          | HTMLElement
          | undefined
        if (!menuItem) throw new Error('Missing dropdown item: Codex')
        await act(async () => menuItem.click())
      }
      context.data = {
        ...original,
        resources: [
          { ...resource, id: 'agents' },
          { ...resource, text: 'Changed elsewhere' },
        ],
        resourceRevisions: {
          'instructions:team': 'v2',
          'instructions:agents': 'other',
        },
      }
      await render()
      request.mockRejectedValueOnce(new Error('资源已被其他操作更新'))
      await act(async () => button('保存').click())
      expect(request).toHaveBeenCalledWith('save-resource', {
        resource: { ...resource, text: 'Draft' },
        replace: true,
        revision: 'v1',
      })
      expect(container.querySelector('textarea')?.value).toBe('Draft')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  },
)

it('opens a selective cleanup preview for saved empty rules', async () => {
  const original = context.data
  const originalStatuses = context.syncStatuses
  context.data = { ...original, resources: [{ ...resource, text: '' }] }
  context.syncStatuses = [
    { targetId: 'codex', statuses: { 'instructions:team': 'synced' } },
  ]
  context.previewSync.mockClear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  )
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <App>
          <GlobalInstructionsPage />
        </App>,
      ),
    )
    const button = [...container.querySelectorAll('button')].find(
      (item) => item.textContent === '预览清除平台规则',
    )
    expect(button?.disabled).toBe(false)
    await act(async () => button?.click())
    expect(context.previewSync).toHaveBeenCalledWith({
      kinds: ['instructions'],
      keys: ['instructions:team'],
      preselectTargetIds: ['codex'],
    })
  } finally {
    context.data = original
    context.syncStatuses = originalStatuses
    await act(async () => root.unmount())
    container.remove()
  }
})
