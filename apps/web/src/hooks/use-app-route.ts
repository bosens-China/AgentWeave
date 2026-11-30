import { useCallback, useEffect, useRef, useState } from 'react'
import type { ResourceKind } from '@agentweave/protocol'
import { resourceKinds } from '../lib/resource-kinds'

export type AppRoute =
  | { section: 'resources'; kind: ResourceKind; explicit: boolean }
  | { section: 'agent'; targetId: string | null; explicit: boolean }
  | { section: 'local'; explicit: boolean }
  | { section: 'github'; explicit: boolean }
  | { section: 'settings'; explicit: boolean }

function validKind(value: string | null): ResourceKind {
  if (value && Object.hasOwn(resourceKinds, value)) return value as ResourceKind
  return 'skill'
}

export function parseRoute(pathname: string, search: string): AppRoute {
  const segment = pathname.replace(/^\/+|\/+$/g, '')
  const params = new URLSearchParams(search)
  const explicit = segment !== ''
  if (segment === 'local') return { section: 'local', explicit }
  if (segment === 'github') return { section: 'github', explicit }
  if (segment === 'settings') return { section: 'settings', explicit }
  if (segment === 'agents')
    return { section: 'agent', targetId: params.get('target'), explicit }
  return {
    section: 'resources',
    kind: validKind(params.get('kind')),
    explicit,
  }
}

function readView() {
  return parseRoute(window.location.pathname, window.location.search)
}

function currentPath() {
  return `${window.location.pathname}${window.location.search}`
}

export function useAppRoute(confirmDiscard: () => Promise<boolean>) {
  const [route, setRoute] = useState<AppRoute>(readView)
  const localDirty = useRef(false)
  const activeRoute = useRef(currentPath())
  const historyIndex = useRef(0)
  const onboardingChecked = useRef(false)

  const handleInitialLoaded = useCallback(
    (snapshot: { initialized: boolean }) => {
      if (onboardingChecked.current) return
      onboardingChecked.current = true
      const current = readView()
      if (!current.explicit && !snapshot.initialized) {
        window.history.replaceState(
          { ...window.history.state, awIndex: historyIndex.current },
          '',
          '/local',
        )
        activeRoute.current = '/local'
        setRoute(parseRoute('/local', ''))
      }
    },
    [],
  )

  const navigate = useCallback(
    async (to: string) => {
      const url = new URL(to, window.location.origin)
      const destination = `${url.pathname}${url.search}`
      if (destination === activeRoute.current) return
      const next = parseRoute(url.pathname, url.search)
      if (localDirty.current && next.section !== 'local') {
        if (!(await confirmDiscard())) return
        localDirty.current = false
      }
      historyIndex.current += 1
      window.history.pushState(
        { ...window.history.state, awIndex: historyIndex.current },
        '',
        destination,
      )
      activeRoute.current = destination
      setRoute(next)
    },
    [confirmDiscard],
  )

  useEffect(() => {
    window.history.replaceState(
      { ...window.history.state, awIndex: historyIndex.current },
      '',
    )
    async function updateView(event: PopStateEvent) {
      const destination = currentPath()
      if (destination === activeRoute.current) return
      const targetIndex =
        typeof event.state?.awIndex === 'number'
          ? event.state.awIndex
          : historyIndex.current
      const delta = targetIndex - historyIndex.current
      const next = readView()
      if (localDirty.current && next.section !== 'local') {
        if (!(await confirmDiscard())) {
          if (delta !== 0) window.history.go(-delta)
          return
        }
        localDirty.current = false
      }
      historyIndex.current = targetIndex
      activeRoute.current = destination
      setRoute(next)
    }
    function preventUnload(event: BeforeUnloadEvent) {
      if (localDirty.current) event.preventDefault()
    }
    window.addEventListener('popstate', updateView)
    window.addEventListener('beforeunload', preventUnload)
    return () => {
      window.removeEventListener('popstate', updateView)
      window.removeEventListener('beforeunload', preventUnload)
    }
  }, [confirmDiscard])

  return {
    route,
    setLocalDirty: useCallback((dirty: boolean) => {
      localDirty.current = dirty
    }, []),
    handleInitialLoaded,
    navigate,
  }
}
