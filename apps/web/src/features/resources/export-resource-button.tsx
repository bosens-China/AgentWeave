import { useState } from 'react'
import { App, Button } from 'antd'
import type { Resource } from '@agentweave/protocol'
import { errorMessage, request, resourceKey } from '../../lib/api'

export function ExportResourceButton({
  resource,
  revision,
}: {
  resource: Resource
  revision?: string
}) {
  const { message } = App.useApp()
  const [exporting, setExporting] = useState(false)

  async function download() {
    setExporting(true)
    try {
      const full = resource.omittedFiles?.length
        ? await request('read-resource', { key: resourceKey(resource) })
        : { resource, revision }
      const json = JSON.stringify(
        { ...full.resource, revision: full.revision ?? revision },
        null,
        2,
      )
      const url = URL.createObjectURL(
        new Blob([json], { type: 'application/json' }),
      )
      const link = document.createElement('a')
      link.href = url
      link.download = resource.kind + '-' + resource.id + '.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setExporting(false)
    }
  }
  return (
    <Button loading={exporting} onClick={() => void download()}>
      导出 JSON
    </Button>
  )
}
