import { Button, Tag } from 'antd'
import { SendOutlined } from '@ant-design/icons'
import type { Resource } from '@agentweave/protocol'
import { KindIcon, KindTag } from '../../../components/shared'
import { resourceKey } from '../../../lib/api'

export function PluginComponents({
  resource,
  components,
  agentFiles,
  ruleFiles,
  platformOverlays,
  jumpToComponentFile,
  onPreview,
  setSelectedFile,
  setTab,
}: {
  resource: Resource
  components: Resource[]
  agentFiles: string[]
  ruleFiles: string[]
  platformOverlays: Array<[string, string[]]>
  jumpToComponentFile: (resource: Resource) => void
  onPreview: (resource: Resource, plugin?: Resource) => void
  setSelectedFile: (file: string) => void
  setTab: (tab: 'files' | 'components') => void
}) {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-3">
      {components.length > 0 && (
        <div className="shrink-0 rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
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
      )}

      {(agentFiles.length > 0 ||
        ruleFiles.length > 0 ||
        platformOverlays.length > 0) && (
        <div className="shrink-0 rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
          {agentFiles.map((filePath, index) => (
            <div
              key={filePath}
              className={`flex items-center justify-between gap-4 px-4 py-3 ${
                index > 0
                  ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                  : ''
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-sm text-[var(--aw-text)] truncate">
                    {filePath.replace(/^agents\//, '').replace(/\.md$/i, '')}
                  </span>
                  <Tag color="geekblue" variant="filled" className="m-0!">
                    子智能体
                  </Tag>
                </div>
                <div className="text-xs font-mono text-[var(--aw-text-muted)] mt-0.5 truncate">
                  {filePath}
                </div>
              </div>
              <Button
                size="small"
                onClick={() => {
                  setSelectedFile(filePath)
                  setTab('files')
                }}
              >
                查看文件
              </Button>
            </div>
          ))}
          {ruleFiles.map((filePath, index) => (
            <div
              key={filePath}
              className={`flex items-center justify-between gap-4 px-4 py-3 ${
                agentFiles.length > 0 || index > 0
                  ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                  : ''
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-sm text-[var(--aw-text)] truncate">
                    {filePath.replace(/^rules\//, '')}
                  </span>
                  <Tag color="purple" variant="filled" className="m-0!">
                    常驻规则
                  </Tag>
                </div>
                <div className="text-xs font-mono text-[var(--aw-text-muted)] mt-0.5 truncate">
                  {filePath}
                </div>
              </div>
              <Button
                size="small"
                onClick={() => {
                  setSelectedFile(filePath)
                  setTab('files')
                }}
              >
                查看文件
              </Button>
            </div>
          ))}
          {platformOverlays.map(([folder, paths], index) => (
            <div
              key={folder}
              className={`flex items-center justify-between gap-4 px-4 py-3 ${
                agentFiles.length > 0 || ruleFiles.length > 0 || index > 0
                  ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                  : ''
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-sm font-mono text-[var(--aw-text)]">
                    {folder}/
                  </span>
                  <Tag color="gold" variant="filled" className="m-0!">
                    平台私有覆盖 · {paths.length} 个文件
                  </Tag>
                </div>
                <div className="text-xs font-mono text-[var(--aw-text-muted)] mt-0.5 truncate">
                  {paths.slice(0, 3).join(' · ')}
                  {paths.length > 3 ? ` 等 ${paths.length} 项` : ''}
                </div>
              </div>
              <Button
                size="small"
                onClick={() => {
                  setSelectedFile(paths[0])
                  setTab('files')
                }}
              >
                查看文件
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
