import { ExportResourceButton } from '../export-resource-button'
import { PluginEditor } from './plugin-editor'
import { PluginComponents } from './plugin-components'
import { PluginFiles } from './plugin-files'
import { useMemo, useState } from 'react'
import { App, Button, Drawer, Popconfirm, Segmented, Tag } from 'antd'
import {
  FileTextOutlined,
  FolderOpenOutlined,
  SendOutlined,
} from '@ant-design/icons'
import type { Resource } from '@agentweave/protocol'
import { KindIcon } from '../../../components/shared'
import {
  decodeFile,
  encodeFile,
  errorMessage,
  request,
  resourceKey,
} from '../../../lib/api'

type PluginTab = 'files' | 'components'

const FORMAT_LABELS: Record<string, string> = {
  portable: '标准格式',
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  pi: 'Pi',
}

const RESERVED_PLUGIN_DOT_DIRS = new Set([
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
  const { message, notification } = App.useApp()
  const files = useMemo(() => resource.files ?? {}, [resource.files])
  const filePaths = useMemo(() => Object.keys(files).sort(), [files])
  const components = resource.components ?? []
  const agentFiles = useMemo(
    () => filePaths.filter((p) => /^agents\/[^/]+\.md$/i.test(p)),
    [filePaths],
  )
  const ruleFiles = useMemo(
    () => filePaths.filter((p) => /^rules\/[^/]+\.(?:md|mdc)$/i.test(p)),
    [filePaths],
  )
  const platformOverlays = useMemo(() => {
    const grouped = new Map<string, string[]>()
    for (const p of filePaths) {
      if (!p.includes('/')) continue
      const top = p.split('/')[0]
      if (
        !top.startsWith('.') ||
        RESERVED_PLUGIN_DOT_DIRS.has(top) ||
        !/^\.[a-z0-9][a-z0-9_-]{0,63}$/.test(top)
      ) {
        continue
      }
      grouped.set(top, [...(grouped.get(top) ?? []), p])
    }
    return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [filePaths])
  const totalCapabilityCount =
    components.length +
    agentFiles.length +
    ruleFiles.length +
    platformOverlays.length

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
      const removed = resource
      await request('delete-resource', { key: resourceKey(removed) })
      onClose()
      await onChanged()
      const noticeKey = `removed:${resourceKey(removed)}`
      notification.success({
        key: noticeKey,
        title: `已从中央仓库删除插件「${removed.name}」`,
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
              {FORMAT_LABELS[resource.format] ?? resource.format}
            </Tag>
          )}
          <span className="text-xs font-normal text-[var(--aw-text-muted)]">
            {filePaths.length} 个文件
            {totalCapabilityCount ? ` · ${totalCapabilityCount} 项能力` : ''}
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
          {tab === 'files' && selectedFile && selectedText !== null && (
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
      <PluginEditor {...{ editor, setEditor, saving, editError, saveEdit }} />
      {totalCapabilityCount > 0 && (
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
                    <span>能力与组件 ({totalCapabilityCount})</span>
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
        <PluginFiles
          {...{
            filePaths,
            selectedFile,
            selectedText,
            lineCount,
            setSelectedFile,
            copyContent,
          }}
        />
      ) : (
        <PluginComponents
          {...{
            resource,
            components,
            agentFiles,
            ruleFiles,
            platformOverlays,
            jumpToComponentFile,
            onPreview,
            setSelectedFile,
            setTab,
          }}
        />
      )}
    </Drawer>
  )
}
