import { Button, Tag } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import type {
  CleanInstructionBlockTarget,
  PluginInstructionBlockStatus,
  TargetInstructionFileSnapshot,
} from '@agentweave/protocol'
import { shortenHomePath } from './instruction-paths'

type PluginInstructionBlockItem =
  TargetInstructionFileSnapshot['pluginBlocks'][number]

const STATUS_META: Record<
  PluginInstructionBlockStatus,
  { label: string; color: string }
> = {
  installed: { label: '生效中', color: 'green' },
  disabled: { label: '插件已停用', color: 'gold' },
  orphaned: { label: '已卸载·残留', color: 'red' },
  unverified: { label: '入口未核验', color: 'gold' },
}

export function PlatformInstructionBlocksCard({
  blocks,
  previewingKey,
  onJumpToBlock,
  onPreviewClean,
}: {
  blocks: Array<{
    file: TargetInstructionFileSnapshot
    block: PluginInstructionBlockItem
  }>
  previewingKey: string | null
  onJumpToBlock: (fileKey: string, line: number) => void
  onPreviewClean: (
    items: CleanInstructionBlockTarget[],
    actionKey: string,
  ) => void
}) {
  if (!blocks.length) return null

  return (
    <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
      <div className="px-4 py-2.5 border-b border-b-solid border-b-[var(--aw-divider)] flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[var(--aw-text)] whitespace-nowrap">
          插件注入的规则区块（{blocks.length} 处）
        </span>
        <span className="text-[var(--aw-text-muted)]">
          「一键清理残留」仅清理已卸载插件的残留区块；已停用或生效中区块可按需单条预览清理
        </span>
      </div>
      <div className="divide-y divide-[var(--aw-divider)]">
        {blocks.map(({ file, block }) => {
          const meta = STATUS_META[block.status]
          const fileKey = `${file.targetId}:${file.path}`
          const rowKey = `${fileKey}:${block.blockId}`
          return (
            <div
              key={rowKey}
              className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-[var(--aw-hover)]/50 transition-colors"
            >
              <div className="flex items-center gap-x-2.5 gap-y-1 flex-wrap min-w-0">
                <Tag
                  variant="filled"
                  color={meta.color}
                  className="m-0! shrink-0"
                >
                  {meta.label}
                </Tag>
                <span className="font-medium text-[var(--aw-text)] shrink-0">
                  {block.pluginName}
                </span>
                <button
                  type="button"
                  onClick={() => onJumpToBlock(fileKey, block.startLine)}
                  className="border-0 bg-transparent p-0 text-left text-xs font-mono text-[var(--aw-text-secondary)] hover:text-[var(--aw-text)] underline decoration-dotted cursor-pointer break-all"
                >
                  {file.targetName} · {shortenHomePath(file.path)} (L
                  {block.startLine}-L{block.endLine})
                </button>
              </div>
              <Button
                size="small"
                danger={block.status === 'orphaned'}
                icon={<DeleteOutlined />}
                className="shrink-0"
                loading={previewingKey === rowKey}
                disabled={
                  block.status === 'unverified' ||
                  (previewingKey !== null && previewingKey !== rowKey)
                }
                onClick={() =>
                  onPreviewClean(
                    [
                      {
                        targetId: file.targetId,
                        path: file.path,
                        blockId: block.blockId,
                      },
                    ],
                    rowKey,
                  )
                }
              >
                预览清理
              </Button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
