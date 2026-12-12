import { useEffect, useMemo, useState } from 'react'
import type { Resource } from '@agentweave/protocol'
import {
  decodeFile,
  errorMessage,
  request,
  resourceKey,
} from '../../../lib/api'

export const PLUGIN_FORMAT_LABELS: Record<string, string> = {
  portable: '标准格式',
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  pi: 'Pi',
}

export const RESERVED_PLUGIN_DOT_DIRS = new Set([
  '.git',
  '.github',
  '.agents',
  '.claude-plugin',
  '.cursor-plugin',
  '.codex-plugin',
  '.antigravity-plugin',
  '.agentweave-runtime',
  '.vscode',
  '.idea',
])

export function pickInitialPluginFile(paths: string[]) {
  return (
    paths.find((p) => /(^|\/)plugin\.json$/i.test(p)) ??
    paths.find((p) => /^package\.json$/i.test(p)) ??
    paths.find((p) => /^README\.md$/i.test(p)) ??
    paths.find((p) => /(^|\/)SKILL\.md$/i.test(p)) ??
    paths[0] ??
    null
  )
}

export function usePluginFileLoader(
  resource: Resource,
  onError: (msg: string) => void,
) {
  const files = useMemo(() => resource.files ?? {}, [resource.files])
  const filePaths = useMemo(
    () => resource.filePaths ?? Object.keys(files).sort(),
    [resource.filePaths, files],
  )
  const binaryFiles = useMemo(
    () => new Set(resource.binaryFiles ?? []),
    [resource.binaryFiles],
  )
  const [selectedFile, setSelectedFile] = useState<string | null>(() =>
    pickInitialPluginFile(filePaths),
  )
  const [loadedFiles, setLoadedFiles] = useState<Record<string, string | null>>(
    {},
  )
  const key = resourceKey(resource)

  const needsFetch = Boolean(
    selectedFile &&
    !binaryFiles.has(selectedFile) &&
    files[selectedFile] === undefined &&
    !Object.hasOwn(loadedFiles, selectedFile),
  )

  useEffect(() => {
    if (!needsFetch || !selectedFile) return
    let cancelled = false
    request('read-resource-file', { key, path: selectedFile })
      .then((res) => {
        if (cancelled) return
        setLoadedFiles((prev) => ({
          ...prev,
          [selectedFile]: res.binary ? null : res.content,
        }))
      })
      .catch((error) => {
        if (cancelled) return
        setLoadedFiles((prev) => ({ ...prev, [selectedFile]: null }))
        onError(errorMessage(error))
      })
    return () => {
      cancelled = true
    }
  }, [needsFetch, selectedFile, key, onError])

  const selectedText =
    !selectedFile || binaryFiles.has(selectedFile)
      ? null
      : files[selectedFile] !== undefined
        ? decodeFile(files[selectedFile])
        : (loadedFiles[selectedFile] ?? null)

  return {
    key,
    filePaths,
    selectedFile,
    setSelectedFile,
    selectedText,
    loadingFile: needsFetch,
    lineCount: selectedText !== null ? selectedText.split(/\r?\n/).length : 0,
  }
}
