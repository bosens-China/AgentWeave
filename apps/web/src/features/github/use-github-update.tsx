import { useState } from 'react'
import { App, List, Tag, Typography } from 'antd'
import type { GithubSource, GithubUpdatePreview } from '@agentweave/protocol'
import { errorMessage, request, sourceLabel } from '../../lib/api'

const githubLabels = {
  add: '新增',
  overwrite: '覆盖',
  delete: '删除',
  link: '关联已有资源',
  unlink: '解除关联',
}

export function useGithubUpdate(onChanged: () => void | Promise<void>) {
  const { message, modal } = App.useApp()
  const [previewingSource, setPreviewingSource] = useState<string | null>(null)

  async function applyGithubUpdate(id: string, preview: GithubUpdatePreview) {
    try {
      const result = await request('sync-github', {
        id,
        token: preview.token,
        replaceShared: preview.shared?.token,
      })
      if ('conflict' in result) throw new Error('共享来源已变更，请重新预览。')
      message.success('已更新中央仓库中的资源')
      await onChanged()
    } catch (error) {
      message.error(errorMessage(error))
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
      modal.confirm({
        title: `预览更新 · ${sourceLabel(source)}`,
        content: (
          <div>
            <Typography.Paragraph>
              GitHub 版本{' '}
              <Typography.Text code>
                {preview.revision.slice(0, 8)}
              </Typography.Text>
            </Typography.Paragraph>
            {preview.changes.length ? (
              <List
                size="small"
                split={false}
                dataSource={preview.changes}
                renderItem={(change) => (
                  <List.Item className="px-0! py-0.5!">
                    <Tag variant="filled">{githubLabels[change.action]}</Tag>{' '}
                    {change.key}
                  </List.Item>
                )}
              />
            ) : (
              <Typography.Paragraph>仅更新来源版本记录</Typography.Paragraph>
            )}
            {preview.shared && (
              <Typography.Paragraph className="whitespace-pre-wrap">
                {preview.shared.message}
              </Typography.Paragraph>
            )}
          </div>
        ),
        okText: '确认更新',
        cancelText: '取消',
        onOk: () => applyGithubUpdate(source.id, preview),
      })
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setPreviewingSource(null)
    }
  }

  return { previewingSource, previewGithubUpdate }
}
