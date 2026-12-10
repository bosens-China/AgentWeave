import {
  Alert,
  Button,
  Checkbox,
  Drawer,
  Empty,
  Input,
  Popconfirm,
  Spin,
  Tag,
  Tooltip,
} from 'antd'
import {
  CheckCircleOutlined,
  LeftOutlined,
  RightOutlined,
} from '@ant-design/icons'
import type {
  ComparedCandidate,
  ResourceKind,
  ScanIssue,
  Selection,
} from '@agentweave/protocol'
import {
  fixSkillNameFrontmatter,
  isInRepository,
  toggleLocalSelection,
} from './selection/import-selection'
import { describeRepositoryConflict } from './repository-conflict'
import { PluginFileTree } from '../../components/plugin-file-tree'

export type ImportSource = {
  name: string
  content: string
  revision: string
  readOnly?: boolean
  binary?: boolean
}

export function ImportSourceDrawer({
  active,
  kind,
  source,
  pluginFiles,
  activePath,
  draft,
  dirty,
  reading,
  saving,
  importing,
  busy,
  activeTitle,
  activePlatformNames,
  activeCandidate,
  activeChecked,
  onToggleActive,
  onOverwriteCandidate,
  activeIssue,
  activeReviewIndex,
  reviewableIds,
  candidates,
  chosen,
  selectedSet,
  onSetChosen,
  onOpen,
  onOpenPluginFile,
  onDraftChange,
  onSave,
  onClose,
}: {
  active: string
  kind: ResourceKind
  source: ImportSource | null
  pluginFiles: string[] | null
  activePath: string | null
  draft: string
  dirty: boolean
  reading: boolean
  saving: boolean
  importing: boolean
  busy: boolean
  activeTitle: string
  activePlatformNames: string[]
  activeCandidate?: ComparedCandidate
  activeChecked?: boolean
  onToggleActive?: (checked: boolean) => void
  onOverwriteCandidate?: (candidate: ComparedCandidate) => void
  activeIssue?: ScanIssue
  activeReviewIndex: number
  reviewableIds: string[]
  candidates: ComparedCandidate[]
  chosen: Selection[]
  selectedSet: Set<string>
  onSetChosen: (next: Selection[]) => void
  onOpen: (id: string, kind: ResourceKind) => void
  onOpenPluginFile: (path: string) => void
  onDraftChange: (value: string) => void
  onSave: (content?: string, successText?: string) => void
  onClose: () => void
}) {
  const skillNameFix =
    activeIssue &&
    source &&
    !source.readOnly &&
    !source.binary &&
    /(^|\/)SKILL\.md$/i.test(activePath ?? source.name)
      ? fixSkillNameFrontmatter(draft, activeIssue.reason)
      : null

  return (
    <Drawer
      open={Boolean(active)}
      width={680}
      destroyOnHidden={false}
      onClose={onClose}
      title={
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span className="truncate">{activeTitle}</span>
          {activeCandidate?.version && (
            <Tag variant="filled" className="shrink-0 m-0!">
              {/^[vV]/.test(activeCandidate.version)
                ? activeCandidate.version
                : `v${activeCandidate.version}`}
            </Tag>
          )}
          {activeCandidate?.author && (
            <span className="text-xs font-normal text-muted shrink-0">
              by {activeCandidate.author}
            </span>
          )}
          {activePlatformNames.map((name) => (
            <Tag key={name} variant="filled" className="shrink-0 m-0!">
              {name}
            </Tag>
          ))}
        </div>
      }
      extra={
        <div className="flex items-center gap-2">
          {activeCandidate &&
            (isInRepository(activeCandidate) ? (
              <Tag
                icon={<CheckCircleOutlined />}
                color="success"
                variant="filled"
              >
                已在仓库
              </Tag>
            ) : activeCandidate.conflictWithRepository ? (
              onOverwriteCandidate && (
                <Popconfirm
                  title={`用本地版本覆盖中央仓库中的「${activeCandidate.resource.name}」？`}
                  description={
                    describeRepositoryConflict(activeCandidate).detail
                  }
                  okText="确认覆盖"
                  cancelText="取消"
                  onConfirm={() => onOverwriteCandidate(activeCandidate)}
                >
                  <Button size="small" type="primary" disabled={busy || dirty}>
                    覆盖中央仓库
                  </Button>
                </Popconfirm>
              )
            ) : (
              <Checkbox
                checked={activeChecked ?? selectedSet.has(activeCandidate.id)}
                disabled={busy}
                onChange={(event) => {
                  if (onToggleActive) {
                    onToggleActive(event.target.checked)
                  } else {
                    onSetChosen(
                      toggleLocalSelection(
                        activeCandidate,
                        candidates,
                        chosen,
                        event.target.checked,
                      ),
                    )
                  }
                }}
              >
                勾选导入
              </Checkbox>
            ))}
          <Button
            size="small"
            icon={<LeftOutlined />}
            disabled={busy || activeReviewIndex <= 0}
            aria-label="上一条"
            onClick={() => {
              if (activeReviewIndex > 0)
                onOpen(reviewableIds[activeReviewIndex - 1], kind)
            }}
          />
          <Button
            size="small"
            icon={<RightOutlined />}
            disabled={
              busy ||
              activeReviewIndex < 0 ||
              activeReviewIndex >= reviewableIds.length - 1
            }
            aria-label="下一条"
            onClick={() => {
              if (
                activeReviewIndex >= 0 &&
                activeReviewIndex < reviewableIds.length - 1
              )
                onOpen(reviewableIds[activeReviewIndex + 1], kind)
            }}
          />
        </div>
      }
    >
      {activeCandidate?.conflictWithRepository &&
        (() => {
          const info = describeRepositoryConflict(activeCandidate)
          return (
            <Alert
              className="mb-3"
              showIcon
              type={info.nonCoreOnly ? 'info' : 'warning'}
              title={
                info.nonCoreOnly
                  ? `核心能力一致 · ${info.badge?.label ?? '仅扩展差异'}`
                  : info.badge
                    ? `与中央仓库存在差异 · ${info.badge.label}`
                    : '与中央仓库存在差异'
              }
              description={info.detail}
            />
          )
        })()}
      {activeCandidate?.resource.kind === 'plugin' &&
        Boolean(activeCandidate.resource.unsupported?.length) &&
        !activeCandidate.conflictWithRepository && (
          <Alert
            className="mb-3"
            showIcon
            type="info"
            title={`包含平台扩展：${activeCandidate.resource.unsupported!.join('、')}`}
            description="允许正常导入中央仓库。分发到不支持这些扩展的平台时，会自动保留并分发核心 Skills / MCP，其余扩展自动跳过并提示。"
          />
        )}
      {activeIssue && (
        <Alert
          className="mb-3"
          showIcon
          type={activeIssue.builtin ? 'info' : 'warning'}
          title={
            activeIssue.builtin
              ? '平台内置资源（只读，无法在此修改）'
              : '校验未通过'
          }
          description={activeIssue.reason}
        />
      )}
      <div
        className={`import-detail ${pluginFiles ? 'import-detail-plugin' : ''}`}
      >
        {pluginFiles && (
          <aside className="plugin-files">
            <div className="plugin-files-title">插件文件</div>
            {pluginFiles.length ? (
              <PluginFileTree
                files={pluginFiles}
                selected={activePath}
                onSelect={onOpenPluginFile}
              />
            ) : (
              <p className="import-group-empty">没有可查看的文件</p>
            )}
          </aside>
        )}
        <div className="import-editor">
          {reading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-[#71717a]">
              <Spin />
              <span>加载中…</span>
            </div>
          ) : source ? (
            <>
              <div className="import-editor-heading">
                <p className="m-0 text-muted text-sm">
                  {source.readOnly
                    ? '该资源由平台内置维护，此处仅支持只读查看。'
                    : '保存将直接修改该 Agent 本机的原文件并重新扫描。'}
                </p>
                {!source.readOnly && (
                  <div className="flex items-center gap-2 shrink-0">
                    {skillNameFix && (
                      <Tooltip
                        title={`将 name 修正为「${skillNameFix.name}」并保存重新校验`}
                      >
                        <Button
                          size="small"
                          disabled={importing || saving}
                          onClick={() => {
                            onDraftChange(skillNameFix.next)
                            onSave(
                              skillNameFix.next,
                              `已将 name 修正为「${skillNameFix.name}」并重新扫描`,
                            )
                          }}
                        >
                          一键修复名称
                        </Button>
                      </Tooltip>
                    )}
                    <Button
                      type="primary"
                      size="small"
                      disabled={importing || !dirty || source.binary}
                      loading={saving}
                      onClick={() => onSave()}
                    >
                      保存并校验
                    </Button>
                  </div>
                )}
              </div>
              {source.binary ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="此文件为二进制格式，暂不支持预览"
                />
              ) : (
                <Input.TextArea
                  aria-label={`${source.readOnly ? '查看' : '编辑'} ${source.name}`}
                  className="editor-text import-editor-text"
                  value={draft}
                  readOnly={source.readOnly}
                  onChange={(event) => onDraftChange(event.target.value)}
                  disabled={saving || importing}
                />
              )}
            </>
          ) : (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                pluginFiles
                  ? '请选择左侧插件文件进行查看'
                  : '暂无可预览的文件内容'
              }
            />
          )}
        </div>
      </div>
    </Drawer>
  )
}
