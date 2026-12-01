import { Button } from 'antd'
import type { Resource } from '@agentweave/protocol'

export function ExportResourceButton({
  resource,
  revision,
}: {
  resource: Resource
  revision?: string
}) {
  function download() {
    const json = JSON.stringify({ ...resource, revision }, null, 2)
    const url = URL.createObjectURL(
      new Blob([json], { type: 'application/json' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = resource.kind + '-' + resource.id + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <Button onClick={download}>导出 JSON</Button>
}
