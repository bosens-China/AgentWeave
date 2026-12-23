import { useCallback, useEffect, useState } from 'react'
import type { NpmAdapterSearchItem } from '@agentweave/protocol'
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Modal,
  Segmented,
  Spin,
  Tag,
} from 'antd'
import {
  CloudDownloadOutlined,
  FolderOpenOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { OperationProgressList } from '../../components/operation-progress'
import { appendProgressStep, type ProgressStepItem } from '../../lib/progress'
import { errorMessage, request } from '../../lib/api'

export function AddNpmPluginModal({
  open,
  onClose,
  onInstalled,
}: {
  open: boolean
  onClose: () => void
  onInstalled: () => Promise<void>
}) {
  const { message } = App.useApp()
  const [tab, setTab] = useState<'npm' | 'local'>('npm')
  const [localPath, setLocalPath] = useState('')
  const [installingLocal, setInstallingLocal] = useState(false)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<NpmAdapterSearchItem[]>([])
  const [loading, setLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [installingPkg, setInstallingPkg] = useState<string | null>(null)
  const [progressSteps, setProgressSteps] = useState<ProgressStepItem[]>([])

  const search = useCallback(async (keyword: string) => {
    setLoading(true)
    setSearchError(null)
    try {
      const result = await request('search-npm-adapters', {
        query: keyword.trim(),
        source: 'all',
        sort: 'downloads',
        from: 0,
        size: 20,
      })
      setItems(result.items)
    } catch (error) {
      setSearchError(errorMessage(error))
      setItems([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return
      setLoading(true)
      setSearchError(null)
      request(
        'search-npm-adapters',
        { query: '', source: 'all', sort: 'downloads', from: 0, size: 20 },
        controller.signal,
      )
        .then((result) => {
          if (!controller.signal.aborted) setItems(result.items)
        })
        .catch((error) => {
          if (!controller.signal.aborted) {
            setSearchError(errorMessage(error))
            setItems([])
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
    }, 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [open])

  async function installPackage(packageName: string) {
    const cleaned = packageName.trim()
    if (!cleaned) return
    setInstallingPkg(cleaned)
    setProgressSteps([])
    try {
      const saved = await request(
        'install-npm-adapter',
        { packageName: cleaned },
        {
          onProgress: (event) => {
            setProgressSteps((prev) => appendProgressStep(prev, event))
          },
        },
      )
      message.success(`已安装平台适配器 ${saved.name}`)
      await onInstalled()
      await search(query)
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setInstallingPkg(null)
    }
  }

  async function installLocalAdapter() {
    const cleaned = localPath.trim()
    if (!cleaned) return
    setInstallingLocal(true)
    setProgressSteps([])
    try {
      const saved = await request(
        'install-adapter',
        { from: cleaned },
        {
          onProgress: (event) => {
            setProgressSteps((prev) => appendProgressStep(prev, event))
          },
        },
      )
      message.success(`已安装平台适配器 ${saved.name}`)
      setLocalPath('')
      setProgressSteps([])
      await onInstalled()
      onClose()
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setInstallingLocal(false)
    }
  }

  const trimmedQuery = query.trim()
  const canDirectInstall =
    /^(@agentweave\/(?:adapter-|agentweave-adapter-)|agentweave-adapter-)[a-z0-9][a-z0-9._-]{0,63}$/.test(
      trimmedQuery,
    )

  const handleClose = () => {
    setProgressSteps([])
    onClose()
  }

  return (
    <Modal
      open={open}
      title="添加平台适配器"
      onCancel={handleClose}
      footer={<Button onClick={handleClose}>关闭</Button>}
      width={560}
      destroyOnHidden
    >
      <div className="flex flex-col gap-3 pt-1">
        <Segmented<'npm' | 'local'>
          value={tab}
          onChange={(next) => {
            setTab(next)
            setProgressSteps([])
          }}
          options={[
            { value: 'npm', label: 'npm 包安装' },
            { value: 'local', label: '本地路径安装' },
          ]}
        />

        {progressSteps.length > 0 && (
          <OperationProgressList steps={progressSteps} title="安装进度" />
        )}

        {tab === 'local' ? (
          <div className="flex flex-col gap-3 pt-1">
            <div className="text-xs text-[var(--aw-text-muted)]">
              支持本地 `.ts` / `.js` / `.mjs` 适配器模块或包含 `package.json`
              的目录路径。
            </div>
            <div className="flex gap-2">
              <Input
                value={localPath}
                onChange={(event) => setLocalPath(event.target.value)}
                onPressEnter={() => void installLocalAdapter()}
                placeholder="/path/to/my-adapter.ts 或 /path/to/adapter-dir"
                prefix={<FolderOpenOutlined />}
                allowClear
              />
              <Button
                type="primary"
                loading={installingLocal}
                disabled={!localPath.trim()}
                onClick={() => void installLocalAdapter()}
              >
                安装
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex gap-2">
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onPressEnter={() => void search(query)}
                placeholder="搜索或输入 npm 包名（如 agentweave-adapter-xxx）"
                prefix={<SearchOutlined />}
                allowClear
              />
              <Button loading={loading} onClick={() => void search(query)}>
                搜索
              </Button>
              {canDirectInstall && (
                <Button
                  type="primary"
                  icon={<CloudDownloadOutlined />}
                  loading={installingPkg === trimmedQuery}
                  onClick={() => void installPackage(trimmedQuery)}
                >
                  直接安装
                </Button>
              )}
            </div>

            {searchError && (
              <Alert type="warning" showIcon title={searchError} />
            )}

            {loading ? (
              <div className="py-10 flex justify-center">
                <Spin />
              </div>
            ) : items.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无匹配的 npm 平台适配器，可直接输入包名安装或切换到「本地路径安装」"
              />
            ) : (
              <div className="flex flex-col gap-2 max-h-[360px] overflow-y-auto pr-0.5">
                {items.map((item) => {
                  const isOfficial = item.source === 'official'
                  return (
                    <div
                      key={item.name}
                      className="flex items-center justify-between gap-3 rounded-lg border border-solid border-[var(--aw-border)] px-3.5 py-2.5"
                    >
                      <div className="min-w-0 flex flex-col gap-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-medium font-mono text-[var(--aw-text)] truncate">
                            {item.name}
                          </span>
                          <Tag
                            variant="filled"
                            color={isOfficial ? 'blue' : 'purple'}
                            className="m-0! text-[11px]"
                          >
                            {isOfficial ? '官方' : '社区'}
                          </Tag>
                          <Tag className="m-0! text-[11px]">
                            v{item.version}
                          </Tag>
                          {item.installed && (
                            <Tag color="green" className="m-0! text-[11px]">
                              已安装
                            </Tag>
                          )}
                        </div>
                        {item.description && (
                          <div className="text-xs text-[var(--aw-text-muted)] truncate">
                            {item.description}
                          </div>
                        )}
                      </div>
                      <Button
                        size="small"
                        type={item.installed ? 'default' : 'primary'}
                        icon={<CloudDownloadOutlined />}
                        loading={installingPkg === item.name}
                        disabled={
                          installingPkg !== null && installingPkg !== item.name
                        }
                        onClick={() => void installPackage(item.name)}
                      >
                        {item.installed ? '更新' : '安装'}
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
