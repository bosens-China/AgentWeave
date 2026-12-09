import { useCallback, useEffect, useState } from 'react'
import type { NpmAdapterSearchItem } from '@agentweave/protocol'
import { Alert, App, Button, Empty, Input, Modal, Spin, Tag } from 'antd'
import { CloudDownloadOutlined, SearchOutlined } from '@ant-design/icons'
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
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<NpmAdapterSearchItem[]>([])
  const [loading, setLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [installingPkg, setInstallingPkg] = useState<string | null>(null)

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
    try {
      const saved = await request('install-npm-adapter', {
        packageName: cleaned,
      })
      message.success(`已安装平台插件 ${saved.name}`)
      await onInstalled()
      await search(query)
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setInstallingPkg(null)
    }
  }

  const trimmedQuery = query.trim()
  const canDirectInstall =
    /^(@agentweave\/(?:adapter-|agentweave-adapter-)|agentweave-adapter-)[a-z0-9][a-z0-9._-]{0,63}$/.test(
      trimmedQuery,
    )

  return (
    <Modal
      open={open}
      title="添加平台插件（npm）"
      onCancel={onClose}
      footer={null}
      width={560}
      destroyOnHidden
    >
      <div className="flex flex-col gap-3 pt-1">
        <div className="flex gap-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onPressEnter={() => void search(query)}
            placeholder="搜索或输入 npm 包名（如 @agentweave/adapter-pi）"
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

        {searchError && <Alert type="warning" showIcon title={searchError} />}

        {loading ? (
          <div className="py-10 flex justify-center">
            <Spin />
          </div>
        ) : items.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="未找到匹配的 npm 平台插件"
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
                      <Tag className="m-0! text-[11px]">v{item.version}</Tag>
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
      </div>
    </Modal>
  )
}
