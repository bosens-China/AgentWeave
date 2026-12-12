import { Alert, Button, Empty, Spin } from 'antd'
import { CopyOutlined } from '@ant-design/icons'
import { PluginFileTree } from '../../../components/plugin-file-tree'

export function PluginFiles({
  filePaths,
  selectedFile,
  selectedText,
  loadingFile,
  lineCount,
  setSelectedFile,
  copyContent,
}: {
  filePaths: string[]
  selectedFile: string | null
  selectedText: string | null
  loadingFile?: boolean
  lineCount: number
  setSelectedFile: (file: string) => void
  copyContent: () => Promise<void>
}) {
  return (
    <>
      {filePaths.length === 0 ? (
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
                  {loadingFile ? (
                    <div className="py-12 flex justify-center">
                      <Spin />
                    </div>
                  ) : selectedText === null ? (
                    <Alert
                      type="info"
                      showIcon
                      title="此文件为二进制格式，暂不支持文本预览（导入与分发时会完整保留）"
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
      )}
    </>
  )
}
