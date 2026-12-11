import { useCallback, useRef, useState } from 'react'
import {
  useBlocker,
  useMatch,
  useNavigate,
  useRouter,
} from '@tanstack/react-router'
import type { ResourceKind } from '@agentweave/protocol'

export type AppRoute =
  | { section: 'plugins' }
  | { section: 'resources'; kind: 'skill' | 'mcp' }
  | { section: 'agent'; targetId: string | null }
  | {
      section:
        | 'instructions'
        | 'instructions-inspect'
        | 'local'
        | 'github'
        | 'settings'
    }

export type NavDestination =
  | { to: '/plugins' }
  | { to: '/resources'; search: { kind: ResourceKind } }
  | { to: '/agents'; search?: { target?: string } }
  | {
      to:
        | '/instructions'
        | '/instructions-inspect'
        | '/local'
        | '/github'
        | '/settings'
    }

export function useAppRoute(confirmDiscard: () => Promise<boolean>) {
  const router = useRouter()
  const navigateRouter = useNavigate()
  const plugins = useMatch({ from: '/plugins', shouldThrow: false })
  const agent = useMatch({ from: '/agents', shouldThrow: false })
  const resources = useMatch({ from: '/resources', shouldThrow: false })
  const instructions = useMatch({ from: '/instructions', shouldThrow: false })
  const instructionsInspect = useMatch({
    from: '/instructions-inspect',
    shouldThrow: false,
  })
  const index = useMatch({ from: '/', shouldThrow: false })
  const local = useMatch({ from: '/local', shouldThrow: false })
  const github = useMatch({ from: '/github', shouldThrow: false })
  const settings = useMatch({ from: '/settings', shouldThrow: false })
  const matchedKind = resources?.search.kind ?? index?.search.kind
  const route: AppRoute = plugins
    ? { section: 'plugins' }
    : agent
      ? { section: 'agent', targetId: agent.search.target ?? null }
      : instructions
        ? { section: 'instructions' }
        : instructionsInspect
          ? { section: 'instructions-inspect' }
          : local
            ? { section: 'local' }
            : github
              ? { section: 'github' }
              : settings
                ? { section: 'settings' }
                : matchedKind === 'skill' || matchedKind === 'mcp'
                  ? { section: 'resources', kind: matchedKind }
                  : { section: 'plugins' }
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
        return navigateRouter({
          to: '/agents',
          search: { target: destination.search?.target },
        })
      return navigateRouter({ to: destination.to })
    },
    [navigateRouter],
  )
  return { route, setLocalDirty, handleInitialLoaded, navigate }
}
