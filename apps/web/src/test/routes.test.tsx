/** @vitest-environment jsdom */
import { createMemoryHistory, createRouter } from '@tanstack/react-router'
import { describe, expect, test } from 'vitest'
import { routeTree } from '../routeTree.gen'

describe('应用路由', () => {
  test('资源地址校验分类，并支持切换页面和历史记录', async () => {
    const history = createMemoryHistory({
      initialEntries: ['/resources?kind=invalid'],
    })
    const router = createRouter({ routeTree, history, isServer: false })
    const unsubscribe = history.subscribe(router.load)
    await router.load()
    expect(router.state.matches.at(-1)?.search).toEqual({ kind: 'skill' })
    await router.navigate({ to: '/resources', search: { kind: 'mcp' } })
    expect(router.state.matches.at(-1)?.search).toEqual({ kind: 'mcp' })
    await router.navigate({ to: '/instructions' })
    expect(router.state.location.pathname).toBe('/instructions')
    await router.navigate({ to: '/instructions-inspect' })
    expect(router.state.location.pathname).toBe('/instructions-inspect')
    await router.navigate({ to: '/agents', search: { target: 'codex' } })
    expect(router.state.matches.at(-1)?.search).toEqual({ target: 'codex' })
    history.back()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(router.state.location.pathname).toBe('/instructions-inspect')
    unsubscribe()
  })
})
