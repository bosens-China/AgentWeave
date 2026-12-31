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
  agentweave import ID ... [--replace ID ...]
                                         导入指定资源（支持 8 位短 ID 前缀、KIND:ID 或资源 ID）
  agentweave list [KIND]                 列出中央资源（可按 skill/mcp/plugin/instructions 过滤）
  agentweave show KIND:ID [--file FILE]  查看中央资源详情（--json 可导出完整 JSON）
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

跨设备 Git 同步与可选守护进程（默认关闭，按需启用）：
  agentweave remote init [URL] [--branch NAME] [--conflict local|remote] [--resolve KIND:ID=local|remote] [--interval SEC] [--no-auto-push] [--no-sync] [--no-sync-deletes] [--no-notify] [--allow-secrets] [--autostart] [--apply --yes] [--json]
                                         交互引导、预览或绑定单个 Git 远程仓库（支持 owner/repo 简写、并集合并与冲突抉择）
  agentweave remote status [--json]      查看远程同步配置、Git 状态、守护进程与开机自启状态
  agentweave remote config [--interval SEC] [--auto-push|--no-auto-push] [--auto-sync|--no-sync] [--sync-deletes|--no-sync-deletes] [--notify|--no-notify] [--allow-secrets|--no-allow-secrets] [--json]
                                         查看或持久化修改远程同步策略（轮询间隔 15~86400 秒、自动推送、通知、私有仓密钥放行等）
  agentweave remote push|pull|sync [--no-sync] [--no-sync-deletes] [--allow-secrets] [--json]
                                         手动推送、拉取（自动精准清理远端已删/策略排除项并安全分发）或双向同步
  agentweave remote resolve [--conflict local|remote] [--resolve KIND:ID=local|remote] [--no-sync] [--allow-secrets] [--apply --yes] [--json]
                                         查看并解决跨设备内容冲突
  agentweave remote watch [--interval SEC] [--once] [--no-watch-fs] [--json]
                                         运行轻量后台守护进程（1m→5m→15m 自适应轮询、锁屏/休眠暂停、解锁/唤醒秒拉、store/ 变更 1 分钟防抖）
  agentweave remote autostart [enable|disable|status] [--interval SEC] [--dry-run] [--json]
                                         可选开启或关闭系统原生开机自启（自动快照当前 PATH；Windows / macOS / Linux）
  agentweave remote disconnect [--yes] [--json]
                                         解除远程同步绑定并关闭开机自启（保留本地 store/）

GitHub 来源、平台适配器与插件构建：
  agentweave github list                 列出已添加的 GitHub 来源
  agentweave github preview URL [--mode auto|git|release] [--release] [--ref REF] [--asset FILE] [--sub-path DIR] [--raw] [--json]
  agentweave github add URL [ID ...] [--mode auto|git|release] [--release] [--ref REF] [--asset FILE] [--sub-path DIR] [--replace ID ...] [--revision REV] [--yes] [--json]
  agentweave github check                检查已添加的 GitHub 来源更新
  agentweave github sync SOURCE_ID [--yes] [--replace-shared]
  agentweave targets [AGENT]             查看已检测 Agent 和支持的类型
  agentweave adapter list|search|add|remove  管理外部平台适配器（npm 包、本地 TS 文件或目录）
  agentweave build [DIR] [--out DIR] [--target AGENT ...] [--plugin-version VER] [--update] [--override SRC=PATH ...] [--marketplace|--no-marketplace] [--pack [--pack-out FILE]]
  agentweave update [DIR] [SOURCE ...] [--source SRC ...] [--override SRC=PATH ...]
  agentweave pack [BUILD_DIR] [--out FILE]
  agentweave capabilities --json         查询 CLI 兼容版本和接入能力
  agentweave check-update                检查 AgentWeave 版本更新
  agentweave self-update [--apply --yes] [--dry-run] [--json]
                                         自动识别包管理器并升级 @agentweave/cli（若已开启开机守护则平滑重启）

全局选项  --root PATH  --json（错误也输出结构化 JSON）  --yes  --help  --version
资源类型  skill  mcp  instructions  plugin`
