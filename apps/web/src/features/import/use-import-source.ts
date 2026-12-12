import { useCallback, useRef, useState } from 'react'
import { App } from 'antd'
import type { ResourceKind, Scan, Selection } from '@agentweave/protocol'
import { errorMessage, request } from '../../lib/api'
import {
  isInRepository,
  toggleLocalSelection,
} from './selection/import-selection'
import type { ImportSource } from './import-source-drawer'

export function useImportSource({
  chosen,
  setChosen,
  importing,
  onScan,
  onDirtyChange,
  confirmDiscard,
}: {
  chosen: Selection[]
  setChosen: (value: Selection[]) => void
  importing: boolean
  onScan: (scan: Scan) => void
  onDirtyChange: (dirty: boolean) => void
  confirmDiscard: () => Promise<boolean>
}) {
  const { message } = App.useApp()
  const [active, setActive] = useState('')
  const [source, setSource] = useState<ImportSource | null>(null)
  const [pluginFiles, setPluginFiles] = useState<string[] | null>(null)
  const [activePath, setActivePath] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const requestNumber = useRef(0)
  const dirtyRef = useRef(false)
  const dirty = source !== null && draft !== source.content

  const closePreview = useCallback(() => {
    requestNumber.current++
    dirtyRef.current = false
    onDirtyChange(false)
    setActive('')
    setSource(null)
    setPluginFiles(null)
    setActivePath(null)
    setReading(false)
  }, [onDirtyChange])

  const open = useCallback(
    async (id: string, targetKind: ResourceKind) => {
      if (id !== active && dirtyRef.current && !(await confirmDiscard())) return
      const number = ++requestNumber.current
      setActive(id)
      dirtyRef.current = false
      onDirtyChange(false)
      setSource(null)
      setPluginFiles(null)
      setActivePath(null)
      setReading(true)
      try {
        if (targetKind === 'plugin') {
          const result = await request('list-scan-files', { id })
          if (number === requestNumber.current) setPluginFiles(result.files)
          return
        }
        const result = await request('read-scan-source', { id })
        if (number !== requestNumber.current) return
        setSource(result)
        setDraft(result.content)
      } catch (error) {
        if (number === requestNumber.current) message.error(errorMessage(error))
      } finally {
        if (number === requestNumber.current) setReading(false)
      }
    },
    [active, message, onDirtyChange, confirmDiscard],
  )

  async function openPluginFile(path: string) {
    if (saving || importing || path === activePath) return
    if (dirtyRef.current && !(await confirmDiscard())) return
    const number = ++requestNumber.current
    dirtyRef.current = false
    onDirtyChange(false)
    setActivePath(path)
    setSource(null)
    setReading(true)
    try {
      const result = await request('read-scan-source', { id: active, path })
      if (number !== requestNumber.current) return
      setSource(result)
      setDraft(result.content)
    } catch (error) {
      if (number === requestNumber.current) message.error(errorMessage(error))
    } finally {
      if (number === requestNumber.current) setReading(false)
    }
  }

  async function save(contentToSave = draft, successText?: string) {
    if (!source) return
    setSaving(true)
    try {
      const next = await request('save-scan-source', {
        id: active,
        ...(pluginFiles && activePath && { path: activePath }),
        revision: source.revision,
        content: contentToSave,
      })
      const updated = next.candidates.find(
        (candidate) => candidate.id === next.updatedId,
      )
      const selection = chosen.find(({ id }) => id === active)
      const remaining = chosen.filter(({ id }) =>
        next.candidates.some(
          (candidate) => candidate.id === id && !isInRepository(candidate),
        ),
      )
      if (
        selection &&
        updated &&
        !isInRepository(updated) &&
        !remaining.some(({ id }) => id === updated.id) &&
        (!updated.conflictWithRepository || selection.replace)
      )
        setChosen(
          toggleLocalSelection(updated, next.candidates, remaining, true),
        )
      else setChosen(remaining)
      onScan(next)
      setActive(pluginFiles && updated ? updated.id : '')
      setSource(null)
      setPluginFiles(
        pluginFiles && updated
          ? (updated.resource.filePaths ??
              Object.keys(updated.resource.files ?? {}).sort())
          : null,
      )
      setActivePath(null)
      dirtyRef.current = false
      onDirtyChange(false)
      message.success(successText ?? '已保存原文件并重新扫描')
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  function updateDraft(value: string) {
    setDraft(value)
    dirtyRef.current = source ? value !== source.content : false
    onDirtyChange(dirtyRef.current)
  }

  async function guardDiscard() {
    if (!dirtyRef.current) return true
    return confirmDiscard()
  }

  return {
    active,
    source,
    pluginFiles,
    activePath,
    draft,
    dirty,
    reading,
    saving,
    closePreview,
    open,
    openPluginFile,
    save,
    updateDraft,
    guardDiscard,
  }
}
