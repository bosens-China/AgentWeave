import { useState } from 'react'
import { App, List, Modal, Tag, Typography } from 'antd'
import type { GithubSource, GithubUpdatePreview } from '@agentweave/protocol'
import { OperationProgressList } from '../../components/operation-progress'
import { appendProgressStep, type ProgressStepItem } from '../../lib/progress'
import { errorMessage, request, sourceLabel } from '../../lib/api'

const githubLabels = {
  add: '新增',
  overwrite: '覆盖',
  delete: '删除',
  link: '关联已有资源',
  unlink: '解除关联',
}

export function useGithubUpdate(onChanged: () => void | Promise<void>) {
  const { message } = App.useApp()
  const [previewingSource, setPreviewingSource] = useState<string | null>(null)
  const [pendingUpdate, setPendingUpdate] = useState<{
    source: GithubSource
    preview: GithubUpdatePreview
  } | null>(null)
  const [applying, setApplying] = useState(false)
  const [progressSteps, setProgressSteps] = useState<ProgressStepItem[]>([])

  async function applyGithubUpdate() {
    if (!pendingUpdate) return
    const { source, preview } = pendingUpdate
    setApplying(true)
    setProgressSteps([])
    try {
      const result = await request(
        'sync-github',
        {
          id: source.id,
          token: preview.token,
          replaceShared: preview.shared?.token,
        },
        {
          onProgress: (event) => {
            setProgressSteps((prev) => appendProgressStep(prev, event))
          },
        },
      )
      if ('conflict' in result) throw new Error('共享来源已变更，请重新预览。')
      setPendingUpdate(null)
      setProgressSteps([])
      message.success('已更新中央仓库中的资源')
      await onChanged()
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setApplying(false)
    }
  }

  async function previewGithubUpdate(source: GithubSource) {
    setPreviewingSource(source.id)
    try {
      const preview = await request('preview-github-update', { id: source.id })
      if (source.revision === preview.revision) {
        message.info('此来源暂无可用更新')
        return
      }
      setProgressSteps([])
      setPendingUpdate({ source, preview })
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setPreviewingSource(null)
    }
  }

  function closeModal() {
    if (applying) return
    setPendingUpdate(null)
    setProgressSteps([])
  }

  const updateModal = pendingUpdate ? (
    <Modal
      open
      title={`预览更新 · ${sourceLabel(pendingUpdate.source)}`}
      onCancel={closeModal}
      onOk={() => void applyGithubUpdate()}
      okText="确认更新"
      cancelText="取消"
      confirmLoading={applying}
      closable={!applying}
      mask={{ closable: !applying }}
      keyboard={!applying}
      cancelButtonProps={{ disabled: applying }}
    >
      <div className="flex flex-col gap-3">
        <Typography.Paragraph className="mb-0!">
          GitHub 版本{' '}
          <Typography.Text code>
            {pendingUpdate.preview.revision.slice(0, 8)}
          </Typography.Text>
        </Typography.Paragraph>
        {pendingUpdate.preview.changes.length ? (
          <List
            size="small"
            split={false}
            dataSource={pendingUpdate.preview.changes}
            renderItem={(change) => (
              <List.Item className="px-0! py-0.5!">
                <Tag variant="filled">{githubLabels[change.action]}</Tag>{' '}
                {change.key}
              </List.Item>
            )}
          />
        ) : (
          <Typography.Paragraph className="mb-0!">
            仅更新来源版本记录
          </Typography.Paragraph>
        )}
        {pendingUpdate.preview.shared && (
          <Typography.Paragraph className="whitespace-pre-wrap mb-0!">
            {pendingUpdate.preview.shared.message}
          </Typography.Paragraph>
        )}
        {progressSteps.length > 0 && (
          <OperationProgressList steps={progressSteps} title="更新进度" />
        )}
      </div>
    </Modal>
  ) : null

  return { previewingSource, previewGithubUpdate, updateModal }
}
