import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ApiAction,
  GithubStatus,
  Overview,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { errorMessage, request } from '../lib/api'

function useDependentQuery<T>(
  action: ApiAction,
  dep: Overview | null,
  enabled: boolean,
) {
  const [refresh, setRefresh] = useState(0)
  const [state, setState] = useState<{
    dep: Overview | null
    refresh: number
    rows: T[]
    error: string
  }>({ dep: null, refresh: -1, rows: [], error: '' })

  useEffect(() => {
    if (!enabled || !dep) return undefined
    const controller = new AbortController()
    request(action, {}, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted)
          setState({ dep, refresh, rows: rows as T[], error: '' })
      })
      .catch((issue) => {
        if (!controller.signal.aborted)
          setState((previous) => ({
            dep,
            refresh,
            rows: previous.rows,
            error: errorMessage(issue),
          }))
      })
    return () => controller.abort()
  }, [action, dep, enabled, refresh])

  const checking = enabled && (state.dep !== dep || state.refresh !== refresh)
  return {
    rows: enabled ? state.rows : [],
    checking,
    error: enabled && !checking ? state.error : '',
    reload: useCallback(() => setRefresh((n) => n + 1), []),
  }
}

export function useWorkspaceData(
  onInitialLoaded?: (snapshot: Overview) => void,
) {
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(true)
  const overviewRevision = useRef(0)
  const initialCallbackRef = useRef(onInitialLoaded)
  useEffect(() => {
    initialCallbackRef.current = onInitialLoaded
  }, [onInitialLoaded])

  const load = useCallback(async (signal?: AbortSignal) => {
    const revision = ++overviewRevision.current
    setChecking(true)
    setError('')
    try {
      const snapshot = await request('overview', { checkDrift: false }, signal)
      if (!signal?.aborted && revision === overviewRevision.current) {
        setData(snapshot)
      }
    } catch (issue) {
      if (
        !(issue instanceof Error && issue.name === 'AbortError') &&
        revision === overviewRevision.current
      )
        setError(errorMessage(issue))
    } finally {
      if (!signal?.aborted && revision === overviewRevision.current)
        setChecking(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const revision = ++overviewRevision.current
    request('overview', { checkDrift: false }, controller.signal)
      .then((snapshot) => {
        if (
          !controller.signal.aborted &&
          revision === overviewRevision.current
        ) {
          setData(snapshot)
          initialCallbackRef.current?.(snapshot)
        }
      })
      .catch((issue) => {
        if (
          !(issue instanceof Error && issue.name === 'AbortError') &&
          revision === overviewRevision.current
        )
          setError(errorMessage(issue))
      })
      .finally(() => {
        if (!controller.signal.aborted && revision === overviewRevision.current)
          setChecking(false)
      })
    return () => controller.abort()
  }, [])

  const github = useDependentQuery<GithubStatus>(
    'check-github',
    data,
    Boolean(data?.sources.length),
  )
  const syncStatus = useDependentQuery<TargetSyncStatus>(
    'sync-status',
    data,
    Boolean(data?.targets.some((t) => t.detected)),
  )

  return {
    data,
    error,
    checking,
    load,
    githubStatus: github.rows,
    githubChecking: github.checking,
    githubError: github.error,
    checkGithub: github.reload,
    syncStatuses: syncStatus.rows,
    syncChecking: syncStatus.checking,
    syncError: syncStatus.error,
    checkSync: syncStatus.reload,
  }
}
