import { useCallback, useRef, useState } from 'react'
import {
  useBlocker,
  useMatch,
  useNavigate,
  useRouter,
} from '@tanstack/react-router'
import type { ResourceKind } from '@agentweave/protocol'

export type AppRoute =
  | { section: 'resources'; kind: ResourceKind }
  | { section: 'agent'; targetId: string | null }
  | { section: 'instructions' | 'local' | 'github' | 'settings' }

export type NavDestination =
  | { to: '/resources'; search: { kind: ResourceKind } }
  | { to: '/agents'; search: { target: string } }
  | { to: '/instructions' | '/local' | '/github' | '/settings' }

export function useAppRoute(confirmDiscard: () => Promise<boolean>) {
  const router = useRouter()
  const navigateRouter = useNavigate()
  const agent = useMatch({ from: '/agents', shouldThrow: false })
  const resources = useMatch({ from: '/resources', shouldThrow: false })
  const instructions = useMatch({ from: '/instructions', shouldThrow: false })
  const index = useMatch({ from: '/', shouldThrow: false })
  const local = useMatch({ from: '/local', shouldThrow: false })
  const github = useMatch({ from: '/github', shouldThrow: false })
  const settings = useMatch({ from: '/settings', shouldThrow: false })
  const route: AppRoute = agent
    ? { section: 'agent', targetId: agent.search.target ?? null }
    : instructions
      ? { section: 'instructions' }
      : local
        ? { section: 'local' }
        : github
          ? { section: 'github' }
          : settings
            ? { section: 'settings' }
            : {
                section: 'resources',
                kind: resources?.search.kind ?? index?.search.kind ?? 'skill',
              }
  const [localDirty, setLocalDirty] = useState(false)
  const onboardingChecked = useRef(false)

  useBlocker({
    shouldBlockFn: async ({ next }) => {
      if (!localDirty || next.pathname.replace(/\/+$/, '') === '/local')
        return false
      const confirmed = await confirmDiscard()
      if (confirmed) setLocalDirty(false)
      return !confirmed
    },
    enableBeforeUnload: localDirty,
  })
  const handleInitialLoaded = useCallback(
    (snapshot: { initialized: boolean }) => {
      if (onboardingChecked.current) return
      onboardingChecked.current = true
      if (router.state.location.pathname === '/' && !snapshot.initialized)
        void navigateRouter({ to: '/local', replace: true })
    },
    [router, navigateRouter],
  )
  const navigate = useCallback(
    (destination: NavDestination) => {
      if (destination.to === '/resources')
        return navigateRouter({ to: '/resources', search: destination.search })
      if (destination.to === '/agents')
        return navigateRouter({ to: '/agents', search: destination.search })
      return navigateRouter({ to: destination.to })
    },
    [navigateRouter],
  )
  return { route, setLocalDirty, handleInitialLoaded, navigate }
}
