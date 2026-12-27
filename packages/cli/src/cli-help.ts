export const help = `AgentWeave — AI-First 多 Agent 全局配置管理工具

核心原语（盘点 → 同步 → 清理 → 差异策略）：
  agentweave inspect [AGENT ...] [--target AGENT ...] [--kind KIND ...] [--all] [--raw] [--json]
                                         只读盘点本机各平台非内置资源、路径与中央仓库对比状态（--all 含内置/账号项）
  agentweave sync AGENT [KIND ...] [--resource KIND:ID ...] [--apply] [--yes] [--json]
                                         确定性单向新增+覆盖分发（不隐式删除未纳管项，返回 untracked 列表）
  agentweave sync --all [--target AGENT ...] [KIND ...] [--apply] [--yes] [--json]
                                         向多个或全部已检测 Agent 分发中央仓库资源
  agentweave prune [AGENT ...] [--all] [--target AGENT ...] [--kind KIND ...] [--resource KIND:ID ...] [--clean-shared] [--apply --yes] [--json]
                                         预览或清理不在中央仓库中或被策略排除的非内置冗余插件、MCP、Skill 与孤立规则区块
  agentweave policy [show] [--json]      查看中央差异分发策略（store/sync-policy.json）
  agentweave policy exclude AGENT (KIND|KIND:ID ... | --clear) [--remove] [--json]
                                         配置或移除指定平台的黑名单排除项（支持资源类型或 KIND:ID）
  agentweave policy only KIND:ID (AGENT ... | --clear) [--json]
                                         限定某项资源仅分发到指定平台（--clear 恢复全平台默认分发）

本机导入与中央仓库管理：
  agentweave                           首次导入或查看状态
  agentweave status [--raw] [--json]   查看本机与跨平台同步状态（感知 sync-policy.json）
  agentweave init [--skip] [--yes]     扫描并选择导入资源（--skip 跳过首次导入）
  agentweave scan [AGENT ...] [--kind KIND ...] [--all]
                                         查看待导入资源、异常项与已移除项（--all 含已导入/内置项）
  agentweave import ID ... [--replace ID ...]
                                         导入指定资源（支持 8 位短 ID 前缀、KIND:ID 或资源 ID）
  agentweave source files ID             查看扫描到的插件文件列表（支持 8 位短 ID 前缀）
  agentweave source read ID [--path FILE]
  agentweave source save ID --file FILE [--path FILE] --revision REV [--yes]
  agentweave list [KIND]                 列出中央资源（可按 skill/mcp/plugin/instructions 过滤）
  agentweave show KIND:ID [--file FILE]  查看中央资源详情（--json 可导出完整 JSON）
  agentweave create skill ID --description TEXT --file FILE [--tag TAG ...]
  agentweave create mcp ID --command PROGRAM [--arg ARG ...] [--env KEY=VALUE ...] [--tag TAG ...]
                                         （--arg 支持 -y 或 --arg=-y 形式）
  agentweave create mcp ID --url URL [--transport streamable-http|sse] [--header KEY=VALUE ...] [--tag TAG ...]
  agentweave create instructions ID --file FILE [--tag TAG ...]
  agentweave save FILE [--overwrite --yes] [--revision REV]
  agentweave remove KIND:ID [--yes]      删除中央资源（配合 prune 从各平台清理旧副本）

全局规则与残留清理：
  agentweave rules show                  查看中央仓库全局规则（store/AGENTS.md）
  agentweave rules set (--file FILE | --text TEXT)
  agentweave rules import AGENT [--save] 从指定平台导入全局规则（--save 直接存入中央仓库）
  agentweave rules sync [AGENT ...] [--target AGENT ...] [--apply --yes]
  agentweave rules inspect [AGENT ...] [--target AGENT ...] [--raw] [--json]
  agentweave rules clean [AGENT ...] [--target AGENT ...] [--plugin NAME ...] [--apply --yes]
  agentweave plugin cleanup [--target AGENT ...] [--plugin NAME ...] [--dry-run] [--apply --yes] [--json]
                                         默认只读预览，追加 --apply --yes（或 --yes）清理各平台已核实的旧插件残留目录

GitHub 来源、平台适配器与插件构建：
  agentweave github list                 列出已添加的 GitHub 来源
  agentweave github preview URL [--mode auto|git|release] [--release] [--ref REF] [--asset FILE] [--sub-path DIR] [--raw] [--json]
  agentweave github add URL [ID ...] [--mode auto|git|release] [--release] [--ref REF] [--asset FILE] [--sub-path DIR] [--replace ID ...] [--revision REV] [--yes] [--json]
  agentweave github check                检查已添加的 GitHub 来源更新
  agentweave github sync SOURCE_ID [--yes] [--replace-shared]
  agentweave targets [AGENT]             查看已检测 Agent 和支持的类型
  agentweave profile [AGENT [KIND ...]]  查看或设置启动检查关注的类型（省略类型则清除）
  agentweave adapter list|search|add|remove  管理外部平台适配器（npm 包、本地 TS 文件或目录）
  agentweave build [DIR] [--out DIR] [--target AGENT ...] [--plugin-version VER] [--update] [--override SRC=PATH ...] [--marketplace|--no-marketplace] [--pack [--pack-out FILE]]
  agentweave update [DIR] [SOURCE ...] [--source SRC ...] [--override SRC=PATH ...]
  agentweave pack [BUILD_DIR] [--out FILE]
  agentweave distribute --from DIR --target AGENT [--apply --yes]
  agentweave capabilities --json         查询 CLI 兼容版本和接入能力
  agentweave check-update                检查 AgentWeave 版本更新

全局选项  --root PATH  --json（错误也输出结构化 JSON）  --yes  --help  --version
资源类型  skill  mcp  instructions  plugin`
