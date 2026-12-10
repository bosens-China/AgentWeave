import { ExportResourceButton } from './export-resource-button'
import { useState } from 'react'
import {
  Alert,
  App,
  Button,
  Drawer,
  Form,
  Input,
  Popconfirm,
  Select,
} from 'antd'
import { SendOutlined } from '@ant-design/icons'
import type { McpTransport, Resource, ResourceKind } from '@agentweave/protocol'
import {
  decodeFile,
  encodeFile,
  errorMessage,
  request,
  resourceKey,
} from '../../lib/api'
import {
  fileEntries,
  newResourceInput,
  parseConfig,
  stringFields,
  type ResourceFields,
} from './resource-form-helpers'
import { resourceKinds } from '../../lib/resource-kinds'
import { PluginDrawer } from './plugin/plugin-drawer'

export function ResourceDrawer({
  resource,
  kind,
  revision,
  onClose,
  onChanged,
  onPreview,
}: {
  resource: Resource | null
  kind: ResourceKind
  revision?: string
  onClose: () => void
  onChanged: () => void | Promise<void>
  onPreview: (resource: Resource, plugin?: Resource) => void
}) {
  const { message, notification } = App.useApp()
  const [form] = Form.useForm<ResourceFields>()
  const transport = Form.useWatch('transport', form) ?? 'stdio'
  const [files, setFiles] = useState<Record<string, string>>(
    resource?.files ?? {},
  )
  const [selectedFile, setSelectedFile] = useState(
    fileEntries(resource)[0]?.[0],
  )
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)

  if (kind === 'plugin' && resource) {
    return (
      <PluginDrawer
        key={resourceKey(resource)}
        revision={revision}
        resource={resource}
        onClose={onClose}
        onChanged={onChanged}
        onPreview={onPreview}
      />
    )
  }

  const newSkill = !resource && kind === 'skill'
  const newMcp = !resource && kind === 'mcp'
  const localMcp = transport === 'stdio'
  const editableText =
    newSkill || kind === 'instructions' || (kind === 'mcp' && !!resource)
  const selectedText = selectedFile ? decodeFile(files[selectedFile]) : null

  async function save(fields: ResourceFields) {
    setSaving(true)
    try {
      if (!resource) {
        await request('create-resource', newResourceInput(kind, fields))
      } else {
        const { name, text } = fields
        const updated = { ...resource, name: name.trim() }
        if (kind === 'instructions') updated.text = text
        if (kind === 'mcp') updated.config = parseConfig(text)
        if (kind === 'skill') updated.files = files
        await request('save-resource', {
          resource: updated,
          replace: true,
          revision,
        })
      }
      message.success('已保存到中央仓库')
      onClose()
      await onChanged()
    } catch (error) {
      message.error(errorMessage(error))
      // 刷新列表供重新打开时使用，抽屉保留当前草稿和打开时的版本。
      if (resource) await onChanged()
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!resource) return
    setRemoving(true)
    try {
      const removed = resource
      await request('delete-resource', { key: resourceKey(removed) })
      onClose()
      await onChanged()
      const noticeKey = `removed:${resourceKey(removed)}`
      notification.success({
        key: noticeKey,
        title: `已从中央仓库删除「${removed.name}」`,
        description:
          '仅删除中央副本。如需同时从各 Agent 平台精准移除，可点击下方按钮预览清理。',
        actions: (
          <Button
            size="small"
            type="primary"
            onClick={() => {
              notification.destroy(noticeKey)
              onPreview(removed)
            }}
          >
            清理各平台副本
          </Button>
        ),
      })
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <Drawer
      open
      onClose={onClose}
      size="min(640px, 100vw)"
      closable={!saving && !removing}
      mask={{ closable: !saving && !removing }}
      keyboard={!saving && !removing}
      title={
        resource?.name ??
        (kind === 'instructions'
          ? '新建全局指令'
          : `新建 ${resourceKinds[kind].name}`)
      }
      footer={
        <div className="flex gap-2 justify-between items-center flex-wrap">
          <div>
            {resource && (
              <Popconfirm
                title="从中央仓库删除此资源？"
                description="下次同步时可预览需要清理的 Agent 副本。"
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={remove}
              >
                <Button danger loading={removing}>
                  删除
                </Button>
              </Popconfirm>
            )}
          </div>
          <div className="flex gap-2 flex-wrap">
            {resource && (
              <ExportResourceButton resource={resource} revision={revision} />
            )}
            {resource && (
              <Button
                onClick={() => onPreview(resource)}
                icon={<SendOutlined />}
              >
                分发
              </Button>
            )}
            <Button
              type="primary"
              loading={saving}
              disabled={removing}
              onClick={form.submit}
            >
              保存
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-0">
        <Form
          form={form}
          name="resource"
          layout="vertical"
          requiredMark={false}
          disabled={saving || removing}
          initialValues={{
            name: resource?.name,
            text:
              kind === 'mcp' && resource
                ? JSON.stringify(resource.config, null, 2)
                : resource?.text,
            transport: 'stdio',
          }}
          onFinish={save}
        >
          <Form.Item
            name="name"
            label={newSkill ? 'Skill 标识' : '名称'}
            rules={[
              { required: true, whitespace: true, message: '请填写资源名称。' },
            ]}
          >
            <Input
              maxLength={newSkill ? 64 : undefined}
              placeholder={newSkill ? '例如 code-review' : undefined}
            />
          </Form.Item>
          {newSkill && (
            <Form.Item
              name="description"
              label="描述"
              rules={[
                {
                  required: true,
                  whitespace: true,
                  message: '请填写 Skill 描述。',
                },
              ]}
            >
              <Input.TextArea
                rows={3}
                maxLength={1024}
                placeholder="这个 Skill 做什么，什么时候使用"
              />
            </Form.Item>
          )}
          {newMcp && (
            <>
              <Form.Item name="transport" label="连接方式">
                <Select<McpTransport>
                  virtual={false}
                  options={[
                    { label: '本地命令（stdio）', value: 'stdio' },
                    {
                      label: '远程地址（Streamable HTTP）',
                      value: 'streamable-http',
                    },
                    { label: '远程地址（旧版 SSE）', value: 'sse' },
                  ]}
                />
              </Form.Item>
              <Form.Item
                key={localMcp ? 'command' : 'url'}
                name={localMcp ? 'command' : 'url'}
                label={localMcp ? '启动命令' : '服务 URL'}
                rules={[
                  {
                    required: true,
                    whitespace: true,
                    message: localMcp ? '请填写启动命令。' : '请填写服务 URL。',
                  },
                ]}
              >
                <Input
                  placeholder={
                    localMcp ? '例如 npx' : 'https://example.com/mcp'
                  }
                />
              </Form.Item>
              {localMcp && (
                <Form.Item name="args" label="启动参数（每行一个）">
                  <Input.TextArea rows={3} />
                </Form.Item>
              )}
              <Form.Item
                key={localMcp ? 'env' : 'headers'}
                name={localMcp ? 'env' : 'headers'}
                label={
                  localMcp ? '环境变量（JSON，可选）' : '请求头（JSON，可选）'
                }
                rules={[
                  {
                    async validator(_, value?: string) {
                      stringFields(value)
                    },
                  },
                ]}
              >
                <Input.TextArea
                  className="editor-text"
                  rows={3}
                  spellCheck={false}
                />
              </Form.Item>
            </>
          )}
          {editableText && (
            <Form.Item
              name="text"
              label={
                newSkill
                  ? 'Skill 正文（Markdown）'
                  : kind === 'mcp'
                    ? 'MCP 配置（JSON）'
                    : '指令内容（Markdown）'
              }
              rules={
                resource
                  ? undefined
                  : [
                      {
                        required: true,
                        whitespace: true,
                        message: '请填写正文。',
                      },
                    ]
              }
            >
              <Input.TextArea
                rows={12}
                className="editor-text"
                spellCheck={false}
              />
            </Form.Item>
          )}
        </Form>
        {selectedFile && (
          <Form layout="vertical" component="div">
            <Form.Item label="文件" htmlFor="resource-file">
              <Select
                id="resource-file"
                value={selectedFile}
                options={fileEntries(resource).map(([path]) => ({
                  label: path,
                  value: path,
                }))}
                onChange={setSelectedFile}
              />
            </Form.Item>
            {selectedText === null ? (
              <Alert type="info" title="此文件为二进制格式" />
            ) : (
              <Input.TextArea
                aria-label={selectedFile}
                rows={12}
                className="editor-text"
                value={selectedText}
                onChange={(event) =>
                  setFiles({
                    ...files,
                    [selectedFile]: encodeFile(event.target.value),
                  })
                }
                spellCheck={false}
              />
            )}
          </Form>
        )}
      </div>
    </Drawer>
  )
}
