export const help = `AgentWeave

  agentweave                           首次导入或查看状态
  agentweave inspect [AGENT ...] [--target AGENT ...] [--kind KIND ...] [--all] [--json]
                                         只读盘点本机各平台非内置资源、路径与中央仓库对比状态（--all 含内置/账号项）
  agentweave sync AGENT [KIND ...] [--resource KIND:ID ...] [--apply] [--yes] [--json]
                                         确定性单向新增+覆盖分发（不隐式删除未纳管项，返回 untracked 列表）
  agentweave sync --all [--target AGENT ...] [KIND ...] [--apply] [--yes] [--json]
                                         向多个或全部已检测 Agent 分发中央仓库资源
  agentweave prune [AGENT ...] [--all] [--target AGENT ...] [--kind KIND ...] [--resource KIND:ID ...] [--clean-shared] [--apply --yes] [--json]
                                         预览或清理不在中央仓库中的非内置冗余插件、MCP、散装 Skill 与孤立规则区块
  agentweave capabilities --json        查询 CLI 兼容版本和接入能力
  agentweave build [DIR] [--out DIR] [--target AGENT ...] [--plugin-version VER] [--update] [--override SRC=PATH ...] [--marketplace|--no-marketplace] [--pack [--pack-out FILE]]  构建静态产物（支持多仓聚合 imports）
  agentweave update [DIR] [SOURCE ...] [--source SRC ...] [--override SRC=PATH ...]  刷新聚合导入源并更新 agentweave-lock.json
  agentweave pack [BUILD_DIR] [--out FILE]  打包 Release 分发归档（默认 ./agentweave-dist.tar.gz）
  agentweave distribute --from DIR --target AGENT [--apply]
  agentweave init [--skip]              扫描并选择导入资源（--skip 跳过首次导入）
  agentweave scan [AGENT ...] [--kind KIND ...] [--all]
                                         查看待导入资源、异常项与已移除项（--all 含已导入/内置项）
  agentweave source files ID             查看扫描到的插件文件列表（支持 8 位短 ID 前缀）
  agentweave source read ID [--path FILE]
  agentweave source save ID --file FILE [--path FILE] --revision REV [--yes]
  agentweave import ID ...               导入指定资源（支持 8 位短 ID 前缀，--replace ID 显式覆盖）
  agentweave list [KIND]                 列出中央资源（可按 skill/mcp/plugin/instructions 过滤）
  agentweave show KIND:ID [--file FILE]  查看中央资源详情（--json 可导出完整 JSON）
  agentweave rules show                  查看中央仓库全局规则（store/AGENTS.md）
  agentweave rules set (--file FILE | --text TEXT)
                                         保存全局规则到中央仓库
  agentweave rules import AGENT [--save] 从指定平台导入全局规则（--save 直接存入中央仓库）
  agentweave rules sync [AGENT ...] [--target AGENT ...] [--apply]
                                         预览或分发全局规则到本机已安装平台
  agentweave rules inspect [AGENT ...] [--target AGENT ...] [--raw]
                                         查看各平台当前全局规则文件及插件规则区块状态
  agentweave rules clean [AGENT ...] [--target AGENT ...] [--plugin NAME ...] [--apply] [--yes]
                                         预览或清理全局规则文件中的插件规则区块（默认仅清理残留）
  agentweave plugin cleanup [--target AGENT ...] [--plugin NAME ...] [--dry-run] [--yes] [--json]  预览或清理各平台已核实的旧插件残留目录
  agentweave create skill ID --description TEXT --file FILE [--tag TAG ...]
  agentweave create mcp ID --command PROGRAM [--arg ARG ...] [--env KEY=VALUE ...] [--tag TAG ...]
  agentweave create mcp ID --url URL [--transport streamable-http|sse] [--header KEY=VALUE ...] [--tag TAG ...]
  agentweave create instructions ID --file FILE [--tag TAG ...]
  agentweave save FILE [--overwrite]     从 JSON 保存资源，覆盖使用导出版本或 --revision REV
  agentweave remove KIND:ID              删除中央资源
  agentweave targets [AGENT]             查看 Agent 和支持的类型
  agentweave adapter list                列出已接入的外部平台适配器与加载诊断
  agentweave adapter search [KEYWORD]    从 npm 搜索 @agentweave/adapter-* / agentweave-adapter-* 平台适配器
  agentweave adapter add SOURCE          接入外部平台适配器（npm 包名、本地 TS 文件或目录）
  agentweave adapter remove ID           移除外部平台适配器
  agentweave profile [AGENT [KIND ...]]  查看或设置启动时检查的类型（省略类型则清除）
  agentweave policy [show] [--json]      查看中央差异分发策略（store/sync-policy.json）
  agentweave policy exclude AGENT (KIND|KIND:ID ... | --clear) [--remove] [--json]
                                         配置或移除指定平台的黑名单排除项（支持资源类型或 KIND:ID）
  agentweave policy only KIND:ID (AGENT ... | --clear) [--json]
                                         限定某项资源仅分发到指定平台（--clear 恢复全平台默认分发）
  agentweave github list                 列出已添加的 GitHub 来源
  agentweave github preview URL [--mode auto|git|release] [--release] [--ref REF] [--asset FILE] [--sub-path DIR]
                                         预览 GitHub 来源中的可导入资源（支持 owner/repo、分支与 Releases）
  agentweave github add URL [ID ...] [--mode auto|git|release] [--release] [--ref REF] [--asset FILE] [--sub-path DIR]
                                         把 GitHub 资源加入中央仓库（--replace ID 覆盖冲突）
  agentweave github check                检查已添加的 GitHub 来源
  agentweave github sync SOURCE_ID [--yes] [--replace-shared]
  agentweave check-update                检查 AgentWeave 版本更新
  agentweave status                      查看本机与跨平台同步状态

全局选项  --root PATH  --json  --yes  --help  --version
资源类型  skill  mcp  instructions  plugin`
