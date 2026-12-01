import { ExportResourceButton } from './export-resource-button'
import { useMemo, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Drawer,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Tag,
} from 'antd'
import {
  CopyOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  SendOutlined,
} from '@ant-design/icons'
import type { Resource } from '@agentweave/protocol'
import { KindIcon, KindTag } from '../../components/shared'
import { PluginFileTree } from '../../components/plugin-file-tree'
import {
  decodeFile,
  encodeFile,
  errorMessage,
  request,
  resourceKey,
} from '../../lib/api'

type PluginTab = 'files' | 'components'

function pickInitialFile(paths: string[]) {
  return (
    paths.find((p) => /(^|\/)plugin\.json$/i.test(p)) ??
    paths.find((p) => /^package\.json$/i.test(p)) ??
    paths.find((p) => /^README\.md$/i.test(p)) ??
    paths.find((p) => /(^|\/)SKILL\.md$/i.test(p)) ??
    paths[0] ??
    null
  )
}

export function PluginDrawer({
  resource,
  revision,
  onClose,
  onChanged,
  onPreview,
}: {
  resource: Resource
  revision?: string
  onClose: () => void
  onChanged: () => void | Promise<void>
  onPreview: (resource: Resource, plugin?: Resource) => void
}) {
  const { message } = App.useApp()
  const files = useMemo(() => resource.files ?? {}, [resource.files])
  const filePaths = useMemo(() => Object.keys(files).sort(), [files])
  const components = resource.components ?? []

  const [tab, setTab] = useState<PluginTab>('files')
  const [selectedFile, setSelectedFile] = useState<string | null>(() =>
    pickInitialFile(filePaths),
  )
  const [removing, setRemoving] = useState(false)

  const [editor, setEditor] = useState<{ path?: string; text: string } | null>(
    null,
  )
  const [saving, setSaving] = useState(false)
  const [editError, setEditError] = useState('')
  function edit(text: string, path?: string) {
    setEditError('')
    setEditor({ text, path })
  }
  async function saveEdit() {
    if (!editor || !revision) return
    setSaving(true)
    try {
      const updated = editor.path
        ? {
            ...resource,
            files: { ...files, [editor.path]: encodeFile(editor.text) },
          }
        : JSON.parse(editor.text)
      if (updated?.kind !== 'plugin' || updated.id !== resource.id)
        throw new Error('请保留此插件的类型和标识。')
      await request('save-resource', {
        resource: updated,
        replace: true,
        fromFile: true,
        revision,
      })
      message.success('已保存插件')
      onClose()
      await onChanged()
    } catch (error) {
      setEditError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }
  const selectedText =
    selectedFile && files[selectedFile] !== undefined
      ? decodeFile(files[selectedFile])
      : null
  const lineCount =
    selectedText !== null ? selectedText.split(/\r?\n/).length : 0

  async function remove() {
    setRemoving(true)
    try {
      await request('delete-resource', { key: resourceKey(resource) })
      message.success('已从中央仓库删除')
      onClose()
      await onChanged()
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setRemoving(false)
    }
  }

  async function copyContent() {
    if (selectedText === null) return
    try {
      await navigator.clipboard.writeText(selectedText)
      message.success('已复制文件内容')
    } catch {
      message.error('复制失败')
    }
  }

  function jumpToComponentFile(component: Resource) {
    const match =
      component.sourcePath && filePaths.includes(component.sourcePath)
        ? component.sourcePath
        : filePaths.find(
            (p) =>
              p.endsWith(`/${component.id}/SKILL.md`) ||
              p === `${component.id}/SKILL.md`,
          )
    if (match) {
      setSelectedFile(match)
      setTab('files')
    }
  }

  return (
    <Drawer
      open
      onClose={onClose}
      size="min(880px, 100vw)"
      closable={!removing}
      mask={{ closable: !removing }}
      keyboard={!removing}
      title={
        <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
          <KindIcon kind="plugin" />
          <span className="font-semibold truncate">{resource.name}</span>
          {resource.format && (
            <Tag variant="filled" className="m-0! text-xs font-mono">
              {resource.format}
            </Tag>
          )}
          <span className="text-xs font-normal text-[var(--aw-text-muted)]">
            {filePaths.length} 个文件
            {components.length ? ` · ${components.length} 项组件` : ''}
          </span>
        </div>
      }
      footer={
        <div className="flex gap-2 justify-between items-center flex-wrap">
          <Popconfirm
            title="从中央仓库删除此插件？"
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
          {resource && (
            <ExportResourceButton resource={resource} revision={revision} />
          )}
          <Button
            disabled={!revision}
            onClick={() => edit(JSON.stringify(resource, null, 2))}
          >
            编辑插件 JSON
          </Button>
          {selectedFile && selectedText !== null && (
            <Button
              disabled={!revision}
              onClick={() => edit(selectedText, selectedFile)}
            >
              编辑当前文件
            </Button>
          )}
          <Button
            type="primary"
            icon={<SendOutlined />}
            disabled={removing}
            onClick={() => onPreview(resource)}
          >
            分发插件
          </Button>
        </div>
      }
      styles={{
        body: {
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          padding: 20,
          overflow: 'hidden',
        },
      }}
    >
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
      {components.length > 0 && (
        <div className="flex items-center justify-between gap-2 shrink-0">
          <Segmented<PluginTab>
            value={tab}
            onChange={setTab}
            options={[
              {
                value: 'files',
                label: (
                  <span className="inline-flex items-center gap-1.5 px-1">
                    <FolderOpenOutlined />
                    <span>文件结构 ({filePaths.length})</span>
                  </span>
                ),
              },
              {
                value: 'components',
                label: (
                  <span className="inline-flex items-center gap-1.5 px-1">
                    <FileTextOutlined />
                    <span>包含组件 ({components.length})</span>
                  </span>
                ),
              },
            ]}
          />
          {resource.unsupported && resource.unsupported.length > 0 && (
            <span className="text-xs text-[var(--aw-text-muted)]">
              含原生扩展：{resource.unsupported.join('、')}
            </span>
          )}
        </div>
      )}

      {tab === 'files' ? (
        filePaths.length === 0 ? (
          <div className="flex-1 flex items-center justify-center rounded-xl border border-solid border-[var(--aw-border)]">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="该插件没有可预览的文件"
            />
          </div>
        ) : (
          <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[260px_minmax(0,1fr)] rounded-xl border border-solid border-[var(--aw-border)] bg-[var(--aw-surface)] overflow-hidden">
            <aside className="min-h-0 overflow-y-auto p-3 border-b md:border-b-0 md:border-r border-solid border-[var(--aw-divider)] bg-[var(--aw-sidebar)]/50">
              <div className="px-1 pb-2 text-xs font-medium text-[var(--aw-text-muted)]">
                目录骨架
              </div>
              <PluginFileTree
                files={filePaths}
                selected={selectedFile}
                defaultExpandAll
                onSelect={setSelectedFile}
              />
            </aside>

            <section className="min-w-0 min-h-0 flex flex-col">
              {selectedFile ? (
                <>
                  <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-b border-b-solid border-b-[var(--aw-divider)] bg-[var(--aw-subtle)]/40">
                    <span
                      className="text-xs font-mono text-[var(--aw-text)] truncate"
                      title={selectedFile}
                    >
                      {selectedFile}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      {selectedText !== null && (
                        <>
                          <span className="text-xs text-[var(--aw-text-muted)] tabular-nums">
                            {lineCount} 行
                          </span>
                          <Button
                            type="text"
                            size="small"
                            icon={<CopyOutlined />}
                            onClick={() => void copyContent()}
                          >
                            复制
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex-1 min-h-0 overflow-auto p-4">
                    {selectedText === null ? (
                      <Alert
                        type="info"
                        showIcon
                        title="此文件为二进制格式，暂不支持文本预览"
                      />
                    ) : (
                      <pre className="m-0 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-[var(--aw-text)]">
                        {selectedText}
                      </pre>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex-1 flex items-center justify-center">
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="点击左侧文件查看内容"
                  />
                </div>
              )}
            </section>
          </div>
        )
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
            {components.map((component, index) => (
              <div
                key={resourceKey(component)}
                className={`flex items-center justify-between gap-4 px-4 py-3 ${
                  index > 0
                    ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                    : ''
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <KindIcon kind={component.kind} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm text-[var(--aw-text)] truncate">
                        {component.name}
                      </span>
                      <KindTag kind={component.kind} />
                    </div>
                    {component.sourcePath && (
                      <div className="text-xs font-mono text-[var(--aw-text-muted)] mt-0.5 truncate">
                        {component.sourcePath}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {component.kind === 'skill' && (
                    <Button onClick={() => jumpToComponentFile(component)}>
                      查看文件
                    </Button>
                  )}
                  <Button
                    icon={<SendOutlined />}
                    onClick={() => onPreview(component, resource)}
                  >
                    单独分发
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Drawer>
  )
}
