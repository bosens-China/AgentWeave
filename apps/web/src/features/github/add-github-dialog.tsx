import { useState } from 'react'
import type {
  ComparedCandidate,
  GithubPreview,
  GithubSourceMode,
  Selection,
} from '@agentweave/protocol'
import { App, Collapse, Form, Input, Modal, Segmented, Tag } from 'antd'
import { GithubOutlined } from '@ant-design/icons'
import { errorMessage, request, resourceKey } from '../../lib/api'
import { appendProgressStep, type ProgressStepItem } from '../../lib/progress'
import { OperationProgressList } from '../../components/operation-progress'
import { CandidateSelection, Warnings } from '../../components/shared'

function suggestedSelections(candidates: ComparedCandidate[]): Selection[] {
  const seenKeys = new Set<string>()
  const result: Selection[] = []
  for (const candidate of candidates) {
    const key = resourceKey(candidate.resource)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    result.push({
      id: candidate.id,
      ...(candidate.conflictWithRepository && { replace: true }),
    })
  }
  return result
}

export function AddGithubDialog({
  onClose,
  onDone,
}: {
  onClose: () => void
  onDone: () => void | Promise<void>
}) {
  const { message } = App.useApp()
  const [url, setUrl] = useState('')
  const [mode, setMode] = useState<GithubSourceMode>('auto')
  const [ref, setRef] = useState('')
  const [asset, setAsset] = useState('')
  const [subPath, setSubPath] = useState('')
  const [preview, setPreview] = useState<GithubPreview | null>(null)
  const [chosen, setChosen] = useState<Selection[]>([])
  const [loading, setLoading] = useState(false)
  const [progressSteps, setProgressSteps] = useState<ProgressStepItem[]>([])

  function buildRequestOptions() {
    return {
      url: url.trim(),
      ...(mode !== 'auto' && { mode }),
      ...(ref.trim() && { ref: ref.trim() }),
      ...(mode === 'release' && asset.trim() && { asset: asset.trim() }),
      ...(mode !== 'release' && subPath.trim() && { subPath: subPath.trim() }),
    }
  }

  function resetPreview() {
    setPreview(null)
    setProgressSteps([])
  }

  async function advance() {
    setLoading(true)
    setProgressSteps([])
    const onProgress = (event: Parameters<typeof appendProgressStep>[1]) => {
      setProgressSteps((prev) => appendProgressStep(prev, event))
    }
    try {
      const opts = buildRequestOptions()
      if (!preview) {
        const result = await request('preview-github', opts, { onProgress })
        const importable = result.candidates.filter(
          (item) => item.status !== 'same',
        )
        setPreview({ ...result, candidates: importable })
        setChosen(suggestedSelections(importable))
        return
      }
      await request(
        'add-github',
        {
          ...opts,
          revision: preview.revision,
          selections: chosen,
        },
        { onProgress },
      )
      onClose()
      message.success('已将 GitHub 资源导入中央仓库')
      await onDone()
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setLoading(false)
    }
  }

  const pluginCandidates = (preview?.candidates ?? []).filter(
    (item) => item.resource.kind === 'plugin',
  )
  const standaloneCandidates = (preview?.candidates ?? []).filter(
    (item) => item.resource.kind !== 'plugin',
  )

  return (
    <Modal
      open
      onCancel={onClose}
      title="添加 GitHub 仓库"
      onOk={advance}
      okText={preview ? `导入 ${chosen.length} 项` : '预览资源'}
      cancelText="取消"
      width={640}
      confirmLoading={loading}
      closable={!loading}
      mask={{ closable: !loading }}
      keyboard={!loading}
      cancelButtonProps={{ disabled: loading }}
      okButtonProps={{ disabled: preview ? !chosen.length : !url.trim() }}
    >
      <Form layout="vertical" component="div">
        <Form.Item
          label={
            <span>
              <GithubOutlined /> GitHub 地址
            </span>
          }
          htmlFor="github-url"
          extra="支持 owner/repo、仓库或目录 URL、以及 Release 链接。默认自动优先检测标准 Release 归档，未命中则回退默认分支。"
          className="mb-3!"
        >
          <Input
            id="github-url"
            placeholder="owner/repo 或 https://github.com/组织/仓库"
            value={url}
            disabled={loading}
            onChange={(event) => {
              setUrl(event.target.value)
              resetPreview()
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !loading && url.trim() && !preview)
                advance()
            }}
          />
        </Form.Item>

        <Collapse
          ghost
          size="small"
          className="mb-3!"
          items={[
            {
              key: 'advanced',
              label: '高级选项（手动指定分支、Release 或子目录）',
              children: (
                <div className="flex flex-col gap-3 pt-1">
                  <div>
                    <div className="text-xs text-[var(--aw-text-muted)] mb-1.5">
                      获取方式
                    </div>
                    <Segmented<GithubSourceMode>
                      value={mode}
                      disabled={loading}
                      onChange={(next) => {
                        setMode(next)
                        resetPreview()
                      }}
                      options={[
                        { value: 'auto', label: '自动（优先 Release）' },
                        { value: 'git', label: 'Git 分支 / 标签' },
                        { value: 'release', label: 'GitHub Releases' },
                      ]}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <div className="text-xs text-[var(--aw-text-muted)] mb-1">
                        {mode === 'release'
                          ? 'Release 标签（留空取最新正式版）'
                          : '分支或标签（留空取默认分支）'}
                      </div>
                      <Input
                        placeholder={
                          mode === 'release' ? '如 v1.0.0' : '如 dist 或 main'
                        }
                        value={ref}
                        disabled={loading}
                        onChange={(event) => {
                          setRef(event.target.value)
                          resetPreview()
                        }}
                      />
                    </div>
                    {mode === 'release' ? (
                      <div>
                        <div className="text-xs text-[var(--aw-text-muted)] mb-1">
                          Release 资产文件名（可选）
                        </div>
                        <Input
                          placeholder="默认 agentweave-dist.tar.gz"
                          value={asset}
                          disabled={loading}
                          onChange={(event) => {
                            setAsset(event.target.value)
                            resetPreview()
                          }}
                        />
                      </div>
                    ) : (
                      <div>
                        <div className="text-xs text-[var(--aw-text-muted)] mb-1">
                          仓库子目录（可选）
                        </div>
                        <Input
                          placeholder="如 skills 或 packages/kit"
                          value={subPath}
                          disabled={loading}
                          onChange={(event) => {
                            setSubPath(event.target.value)
                            resetPreview()
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              ),
            },
          ]}
        />
      </Form>
      {(loading || progressSteps.length > 0) && (
        <div className="mb-3">
          <OperationProgressList
            steps={progressSteps}
            title={preview ? '导入进度' : '拉取与解析进度'}
          />
        </div>
      )}
      {preview && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 flex-wrap text-xs text-[var(--aw-text-muted)]">
            <Tag
              variant="filled"
              color={preview.sourceMode === 'release' ? 'purple' : 'blue'}
              className="m-0!"
            >
              {preview.sourceMode === 'release' ? 'GitHub Release' : 'Git 仓库'}
            </Tag>
            <span className="font-mono">{preview.revision.slice(0, 24)}</span>
            {preview.asset && <span>资产：{preview.asset}</span>}
            {preview.subPath && <span>子目录：{preview.subPath}</span>}
          </div>
          <Warnings warnings={preview.warnings} />
          {pluginCandidates.length > 0 && standaloneCandidates.length > 0 ? (
            <div className="flex flex-col gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--aw-text-muted)] mb-1.5">
                  插件（{pluginCandidates.length}）
                </div>
                <CandidateSelection
                  candidates={pluginCandidates}
                  targets={[]}
                  chosen={chosen}
                  setChosen={setChosen}
                />
              </div>
              <div>
                <div className="text-xs font-medium text-[var(--aw-text-muted)] mb-1.5">
                  Skills & MCP / 其他（{standaloneCandidates.length}）
                </div>
                <CandidateSelection
                  candidates={standaloneCandidates}
                  targets={[]}
                  chosen={chosen}
                  setChosen={setChosen}
                />
              </div>
            </div>
          ) : (
            <CandidateSelection
              candidates={preview.candidates}
              targets={[]}
              chosen={chosen}
              setChosen={setChosen}
            />
          )}
        </div>
      )}
    </Modal>
  )
}
