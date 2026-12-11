import { useMemo, useState } from 'react'
import { App, Button, Dropdown, Input, Tag } from 'antd'
import {
  CloudUploadOutlined,
  DownloadOutlined,
  SaveOutlined,
} from '@ant-design/icons'
import type { Target } from '@agentweave/protocol'
import { resourceKey, errorMessage, request } from '../../lib/api'
import { useAppContext } from '../../lib/app-context'

type InstructionDraft = { text: string; key: string; revision?: string }

function shortenHomePath(filePath: string): string {
  return filePath
    .replace(/^\/(?:Users|home)\/[^/]+/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~')
}

function primaryInstructionsPath(target: Target): string | undefined {
  const paths = target.instructionsPaths
  if (!paths?.length) return undefined
  const preferred =
    paths.find((item) => !item.toLowerCase().includes('.override.')) ?? paths[0]
  return shortenHomePath(preferred)
}

export function GlobalInstructionsPage() {
  const { message } = App.useApp()
  const { data, syncStatuses, load, previewSync } = useAppContext()

  const existing = useMemo(
    () =>
      data?.resources.find(
        (item) => item.kind === 'instructions' && item.id === 'agents',
      ) ?? data?.resources.find((item) => item.kind === 'instructions'),
    [data],
  )

  const existingKey = existing ? resourceKey(existing) : 'instructions:agents'
  const revision = existing ? data?.resourceRevisions[existingKey] : undefined
  const savedText = existing?.text ?? ''

  const [draft, setDraft] = useState<InstructionDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [pulling, setPulling] = useState<string | null>(null)

  const text = draft?.text ?? savedText
  const dirty =
    draft !== null && (draft.key !== existingKey || draft.text !== savedText)
  const lineCount = text ? text.split(/\r?\n/).length : 0

  function editText(nextText: string) {
    setDraft((current) => ({
      ...(current ?? { key: existingKey, revision }),
      text: nextText,
    }))
  }

  // Show all installed platforms that support global rules (even if their rules file hasn't been created yet)
  const instructionTargets = useMemo(
    () =>
      (data?.targets ?? []).filter(
        (target) => target.detected && target.kinds.includes('instructions'),
      ),
    [data],
  )

  const syncByTarget = useMemo(
    () => new Map(syncStatuses.map((item) => [item.targetId, item])),
    [syncStatuses],
  )

  async function saveText(): Promise<string | null> {
    if (!draft) return null
    setSaving(true)
    try {
      if (draft.revision !== undefined) {
        const resource = data?.resources.find(
          (item) => resourceKey(item) === draft.key,
        )
        if (!resource) throw new Error('资源已被删除，请重新打开后再保存。')
        await request('save-resource', {
          resource: { ...resource, text: draft.text },
          replace: true,
          revision: draft.revision,
        })
      } else {
        await request('create-resource', {
          kind: 'instructions',
          id: 'agents',
          text: draft.text,
        })
      }
      await load()
      setDraft((current) => (current === draft ? null : current))
      message.success('已保存到中央仓库')
      return draft.key
    } catch (error) {
      message.error(errorMessage(error))
      return null
    } finally {
      setSaving(false)
    }
  }

  async function handleDistribute() {
    let key: string | null = existingKey
    let justSaved = false
    if (dirty || !existing) {
      if (!existing && !text.trim()) {
        message.warning('请先填写全局规则正文')
        return
      }
      key = await saveText()
      if (!key) return
      justSaved = true
    }
    const detectedIds = instructionTargets
      .filter((target) => target.detected)
      .map((target) => target.id)
    const preselect =
      justSaved || !text.trim()
        ? detectedIds
        : detectedIds.filter((id) => {
            const status = syncByTarget.get(id)?.statuses[key!]
            return status !== 'synced'
          })
    previewSync({
      kinds: ['instructions'],
      keys: [key],
      ...(preselect.length ? { preselectTargetIds: preselect } : {}),
    })
  }

  async function pullFromTarget(targetId: string, targetName: string) {
    setPulling(targetId)
    try {
      const result = await request('read-target-instructions', { targetId })
      if (!result.content && !result.rawContent) {
        message.info(`${targetName} 当前没有全局规则内容`)
        return
      }
      setDraft({ text: result.content, key: existingKey, revision })
      message.success(
        result.managed
          ? `已从 ${targetName} 导入 AgentWeave 区块内容`
          : `已从 ${targetName} 导入全局规则原文`,
      )
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setPulling(null)
    }
  }

  const importMenuItems = instructionTargets.map((target) => {
    const pathLabel = primaryInstructionsPath(target)
    return {
      key: target.id,
      label: (
        <div className="flex items-center justify-between gap-4 min-w-[220px]">
          <span className="font-medium">{target.name}</span>
          {pathLabel && (
            <span className="text-xs font-mono text-[var(--aw-text-muted)]">
              {pathLabel}
            </span>
          )}
        </div>
      ),
      onClick: () => void pullFromTarget(target.id, target.name),
    }
  })

  const storePath = data?.workspacePath
    ? `${shortenHomePath(data.workspacePath)}/AGENTS.md`
    : undefined

  return (
    <div className="w-full flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-1 min-w-[240px] flex-wrap">
          <span className="text-xs text-[var(--aw-text-muted)]">
            {storePath ? (
              <>
                中央仓库：<code className="font-mono">{storePath}</code> ·{' '}
              </>
            ) : null}
            分发时仅更新平台文件内的{' '}
            <code className="px-1 py-0.5 rounded bg-[var(--aw-subtle)] text-[11px]">
              &lt;!-- agentweave:start --&gt;
            </code>{' '}
            区块
          </span>
          {dirty && (
            <Tag variant="filled" color="gold" className="m-0! text-[11px]">
              未保存
            </Tag>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {instructionTargets.length > 0 && (
            <Dropdown menu={{ items: importMenuItems }} trigger={['click']}>
              <Button icon={<DownloadOutlined />} loading={pulling !== null}>
                从其他 Agent 导入
              </Button>
            </Dropdown>
          )}
          <Button
            icon={<SaveOutlined />}
            loading={saving}
            disabled={!dirty}
            onClick={() => void saveText()}
          >
            保存
          </Button>
          <Button
            type="primary"
            icon={<CloudUploadOutlined />}
            loading={saving}
            disabled={
              (!existing && !text.trim()) || instructionTargets.length === 0
            }
            onClick={() => void handleDistribute()}
          >
            {existing && !text.trim() ? '预览清除平台规则' : '分发到平台'}
          </Button>
        </div>
      </div>

      <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden flex flex-col">
        <div className="px-4 py-2.5 border-b border-b-solid border-b-[var(--aw-divider)] flex items-center justify-between gap-3 text-xs text-[var(--aw-text-muted)]">
          <span className="font-medium text-[var(--aw-text)]">
            全局规则正文（Markdown）
          </span>
          <span className="tabular-nums">
            {lineCount} 行 · {text.length} 字符
          </span>
        </div>
        <div className="p-3">
          <Input.TextArea
            variant="borderless"
            value={text}
            onChange={(event) => editText(event.target.value)}
            placeholder="在这里编写个人全局规则（无需手写区块注释），或点击右上角「从其他 Agent 导入」载入已有规则…"
            autoSize={{ minRows: 18, maxRows: 34 }}
            className="font-mono! text-[13px]! leading-relaxed! px-1!"
          />
        </div>
      </div>
    </div>
  )
}
