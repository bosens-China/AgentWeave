/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from 'antd'
import { afterEach, expect, it, vi } from 'vitest'
import { PlatformInstructionsPage } from '../features/instructions/platform-instructions-page'

const request = vi.hoisted(() => vi.fn())
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  request,
}))

const context = {
  data: {
    targets: [
      { id: 'codex', name: 'Codex', detected: true, kinds: ['instructions'] },
    ],
  },
}
vi.mock('../lib/app-context', () => ({ useAppContext: () => context }))

afterEach(() => {
  vi.unstubAllGlobals()
  request.mockReset()
})

it('renders platform files, highlights orphaned plugin blocks, previews diff, and applies cleanup', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  )

  const initialFiles = {
    files: [
      {
        targetId: 'codex',
        targetName: 'Codex',
        path: '/Users/demo/.codex/AGENTS.md',
        exists: true,
        managed: true,
        rawContent: [
          '<!-- agentweave:start -->',
          'My rule.',
          '<!-- agentweave:end -->',
          '<!-- agentweave:ghost-kit:start -->',
          'Ghost rule.',
          '<!-- agentweave:ghost-kit:end -->',
        ].join('\n'),
        personalContent: 'My rule.',
        pluginBlocks: [
          {
            blockId: 'agentweave:ghost-kit',
            pluginName: 'ghost-kit',
            status: 'orphaned' as const,
            content: 'Ghost rule.',
            startLine: 4,
            endLine: 6,
          },
        ],
      },
    ],
  }

  request.mockResolvedValueOnce(initialFiles)

  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => {
      root.render(
        <App>
          <PlatformInstructionsPage />
        </App>,
      )
    })

    expect(container.textContent).toContain('发现 1 处插件卸载残留')
    expect(container.textContent).toContain('ghost-kit')
    expect(container.textContent).toContain('Ghost rule.')

    request.mockResolvedValueOnce({
      previews: [
        {
          targetId: 'codex',
          targetName: 'Codex',
          path: '/Users/demo/.codex/AGENTS.md',
          blockIds: ['agentweave:ghost-kit'],
          beforeText: initialFiles.files[0].rawContent + '\n',
          afterText:
            '<!-- agentweave:start -->\nMy rule.\n<!-- agentweave:end -->\n',
          willDeleteFile: false,
        },
      ],
    })

    const cleanBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('一键清理残留'),
    )
    expect(cleanBtn).toBeDefined()
    await act(async () => cleanBtn!.click())

    expect(request).toHaveBeenCalledWith('preview-clean-instruction-blocks', {
      items: [
        {
          targetId: 'codex',
          path: '/Users/demo/.codex/AGENTS.md',
          blockId: 'agentweave:ghost-kit',
        },
      ],
    })
    expect(document.body.textContent).toContain('确认清理插件规则区块')
    expect(document.body.textContent).toContain('-agentweave:ghost-kit')

    request.mockResolvedValueOnce({
      cleaned: [
        {
          targetId: 'codex',
          targetName: 'Codex',
          path: '/Users/demo/.codex/AGENTS.md',
          blockIds: ['agentweave:ghost-kit'],
          beforeText: '',
          afterText: '',
          willDeleteFile: false,
        },
      ],
    })
    request.mockResolvedValueOnce({
      files: [
        {
          ...initialFiles.files[0],
          rawContent:
            '<!-- agentweave:start -->\nMy rule.\n<!-- agentweave:end -->\n',
          pluginBlocks: [],
        },
      ],
    })

    const confirmBtn = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('确认清理（1 处）'),
    )
    expect(confirmBtn).toBeDefined()
    await act(async () => confirmBtn!.click())

    expect(request).toHaveBeenCalledWith('apply-clean-instruction-blocks', {
      items: [
        {
          targetId: 'codex',
          path: '/Users/demo/.codex/AGENTS.md',
          blockId: 'agentweave:ghost-kit',
        },
      ],
    })
    expect(container.textContent).toContain('无插件卸载残留')
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
