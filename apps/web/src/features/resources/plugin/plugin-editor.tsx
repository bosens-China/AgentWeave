import { Alert, Input, Modal } from 'antd'

type Editor = { path?: string; text: string } | null
export function PluginEditor({
  editor,
  setEditor,
  saving,
  editError,
  saveEdit,
}: {
  editor: Editor
  setEditor: (editor: Editor) => void
  saving: boolean
  editError: string
  saveEdit: () => void
}) {
  return (
    <Modal
      title={editor?.path ?? '编辑插件 JSON'}
      open={editor !== null}
      onCancel={() => {
        if (!saving) setEditor(null)
      }}
      mask={{ closable: false }}
      confirmLoading={saving}
      okText="保存到中央仓库"
      onOk={saveEdit}
    >
      {editError && <Alert type="error" showIcon title={editError} />}
      <Input.TextArea
        aria-label="插件内容"
        rows={18}
        disabled={saving}
        value={editor?.text}
        onChange={(e) => {
          if (editor) setEditor({ ...editor, text: e.target.value })
        }}
      />
    </Modal>
  )
}
