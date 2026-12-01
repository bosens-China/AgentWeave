import { useState } from 'react'
import { Alert, App, Checkbox, Input, Modal } from 'antd'
import { errorMessage, request } from '../../lib/api'

export function ResourceJsonDialog({ onClose }: { onClose: () => void }) {
  const { message } = App.useApp()
  const [text, setText] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    setSaving(true)
    try {
      const resource = JSON.parse(text)
      if (overwrite && !resource?.revision)
        throw new Error('请使用从网页或 CLI 导出的带 revision 的资源。')
      await request('save-resource', {
        resource,
        fromFile: true,
        replace: overwrite,
        revision: overwrite ? resource.revision : undefined,
      })
      message.success('已保存到中央仓库')
      onClose()
    } catch (issue) {
      setError(errorMessage(issue))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      open
      title="导入资源 JSON"
      okText="保存到中央仓库"
      okButtonProps={{ disabled: !text.trim() }}
      onOk={save}
      confirmLoading={saving}
      onCancel={() => {
        if (!saving) onClose()
      }}
    >
      <div className="flex flex-col gap-3">
        <input
          type="file"
          aria-label="选择资源 JSON 文件"
          accept=".json,application/json"
          disabled={saving}
          onChange={async (e) => {
            const file = e.target.files?.[0]
            if (!file) return
            setSaving(true)
            try {
              setText(await file.text())
              setError('')
            } catch (issue) {
              setError(errorMessage(issue))
            } finally {
              setSaving(false)
            }
          }}
        />
        <Input.TextArea
          rows={14}
          aria-label="资源 JSON"
          placeholder="粘贴从网页或 CLI 导出的资源 JSON"
          value={text}
          disabled={saving}
          onChange={(e) => setText(e.target.value)}
        />
        <Checkbox
          disabled={saving}
          checked={overwrite}
          onChange={(e) => setOverwrite(e.target.checked)}
        >
          覆盖已有资源
        </Checkbox>
        {error && <Alert type="error" title={error} showIcon />}
      </div>
    </Modal>
  )
}
