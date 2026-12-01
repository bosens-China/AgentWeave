import { useCallback, useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Overview } from '@agentweave/protocol'
import { errorMessage, request, onWorkspaceChange } from '../lib/api'

export function useWorkspaceData(
  onInitialLoaded?: (snapshot: Overview) => void,
) {
  const client = useQueryClient()
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: ({ signal }) => request('overview', { checkDrift: false }, signal),
  })
  const data = overview.data ?? null
  const hasSources = Boolean(data?.sources.length)
  const hasTargets = Boolean(data?.targets.some((target) => target.detected))
  const github = useQuery({
    queryKey: ['check-github'],
    queryFn: ({ signal }) => request('check-github', {}, signal),
    enabled: hasSources,
  })
  const sync = useQuery({
    queryKey: ['sync-status'],
    queryFn: ({ signal }) => request('sync-status', {}, signal),
    enabled: hasTargets,
  })
  const callbackRef = useRef(onInitialLoaded)
  useEffect(() => {
    callbackRef.current = onInitialLoaded
  }, [onInitialLoaded])
  useEffect(() => {
    if (data) callbackRef.current?.(data)
  }, [data])

  const refreshOverview = overview.refetch
  const load = useCallback(async () => {
    await client.cancelQueries({ queryKey: ['overview'], exact: true })
    const result = await refreshOverview({ cancelRefetch: true })
    if (result.isSuccess) {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['check-github'] }),
        client.invalidateQueries({ queryKey: ['sync-status'] }),
      ])
    }
  }, [client, refreshOverview])
  useEffect(
    () =>
      onWorkspaceChange(() => {
        void load()
      }),
    [load],
  )

  return {
    data,
    error: overview.error ? errorMessage(overview.error) : '',
    checking: overview.isFetching,
    load,
    githubStatus: hasSources ? (github.data ?? []) : [],
    githubChecking: hasSources && github.isFetching,
    githubError: hasSources && github.error ? errorMessage(github.error) : '',
    checkGithub: () => {
      void github.refetch()
    },
    syncStatuses: hasTargets ? (sync.data ?? []) : [],
    syncChecking: hasTargets && sync.isFetching,
    syncError: hasTargets && sync.error ? errorMessage(sync.error) : '',
    checkSync: () => {
      void sync.refetch()
    },
  }
}
