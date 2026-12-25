# AgentWeave 产品需求

AgentWeave 是面向本机用户级全局配置的 Agent 资源平台，由四块清晰、正交的能力组成：

1. **统一标准协议（`@agentweave/protocol`）**：定义中立插件目录规范、标准 MCP 模型、统一纯 TypeScript 平台插件协议（`defineAdapter`）与自描述构建安装清单（`agentweave-build.json`）。
2. **Core 构建核心（`@agentweave/core`）**：类 Vite 工程体验（`agentweave/` + `agentweave.config.ts`），本地 / CI 阶段一次性编译多平台成品包并产出含声明式安装步骤的 `agentweave-build.json`。
3. **独立安装器 CLI（`@agentweave/install`）**：面向**单插件终端消费者**（适合贴在插件作者 README 中一键分发）的零运行时依赖极简 `npx` 包；无状态、不建立中央仓库，拉取远程 Git 仓库 / Release 归档或本地构建目录，严格消费 `agentweave-build.json` 直接安装或卸载到 1 个或多个本机全局平台。
4. **中央仓库、Web 界面与管理型 CLI（`@agentweave/cli`，内置 `apps/web`）**：面向**长期管理本机全部 Agent 全局配置的个人用户**；在 `~/AgentWeave/store/` 中立存储本机资源，提供简洁流畅的本地 Web 界面（`agentweave ui`）与 1:1 对标的管理型 CLI（含非交互与 `--json` 输出）。

### 双入口定位与共存边界

- **按人群分轨**：只想一键安装单个插件而不建中央仓库的用户走 `@agentweave/install`；需要集中维护多 Agent 个人规则、Skills、MCP、插件版本漂移与拆包分发（如 OpenCode）的用户走 `@agentweave/cli` / Web UI。
- **共存安全**：由 `@agentweave/install` 独立安装、未纳管进中央仓库的插件，在 `@agentweave/cli` 同步时默认受保护不被误删，且其写入的规则区块可被 `/instructions-inspect` 正常识别；已纳入中央仓库管理的插件应统一在管理端更新与卸载，避免双端同时覆写同一插件。

## 使用范围与非目标

- **范围内**：本机用户级全局配置；内置 4 个核心平台（**Antigravity、Codex、Claude Code、Cursor**）；外部纯 TypeScript 平台插件扩展；共享技能池（`~/.agents/skills`）；GitHub 远程发现与更新。
- **非目标**：
  - 不支持项目级（具体业务代码仓库内）分发或安装。
  - 不支持跨电脑云同步或团队共享服务。
  - 独立安装器 CLI 不处理未经过 Core 构建的仓库（缺少 `agentweave-build.json` 直接报错中止）。
  - Web 平台插件不提供前端自定义 UI 组件插槽或页面脚本注入。

## 中立中央仓库（`~/AgentWeave/store/`）

- CLI 与本地网页共用同一份中立中央仓库（默认 `~/AgentWeave/store/`，旧版 `codex/` 与 SQLite 仓库在首次读取时自动迁移并保留原目录备份）：
  - 全局规则：`store/AGENTS.md`（纯 Markdown 正文，不含注释标记）
  - Skills：`store/skills/<id>/SKILL.md` 及附属文件与可执行权限
  - MCP：`store/mcp.json`（独立中立 JSON 标准格式，基于 MCP `2026-07-28` 的 `stdio` 与 `streamable-http` 并兼容旧版 `sse`，统一 `${VAR}` / `${PLUGIN_ROOT}` / `enabled` / `options.<targetId>`；Codex 风格的可选放行白名单 `envVars` 仅写入 Codex `env_vars`，其余 stdio 目标默认继承父进程环境变量，不再把 `envVars` 强行展开成字面模板）
  - 插件：`store/plugins/<id>/`（导入常规内置平台插件时自动无感归一化为标准协议，并将平台专有 MCP 扩展字段保入 `options.<targetId>`；无法无损还原的特殊结构与双清单仓库自动保留原样；同步与扫描比对在文件语法合法前提下忽略无意义的 JSON 缩进/键序与文本换行差异，损坏的 JSON 绝不忽略）
  - 外部平台插件：`adapters/<id>/`（纯 TypeScript 模块，不再支持 `.json` / `adapter.json` 适配器）

## 内置平台与纯 TypeScript 外部平台插件

- 管理端和独立安装器只通过可执行程序或桌面应用识别官方平台。安装时，`--all` 和交互输入 `all` 只选择检测到且支持安装的平台。未检测到时可以用 `--target` 指定目标。
- **官方适配器（统一收口于 `adapters/`）**：在根级私有 workspace 包 `adapters/`（`@agentweave/adapters`，零第三方依赖）内分为两个目录——**核心内置 4 平台 `adapters/builtin/`**（Codex、Claude Code、Cursor、Antigravity，默认构建目标、完整插件支持）与**官方外展平台 `adapters/extended/`**（Pi 及后续按需收录的外展平台，有限支持），每个平台以 4 阶段纯 TypeScript 能力对象（`paths` / `resolvePaths`、`build`、`installer`、`manage`）声明能力，由 `adapters/index.ts` 集中注册。`@agentweave/core`、`@agentweave/install` 与 `@agentweave/cli` 三端按需消费并在 `tsdown` 构建时内联打包，不单独向 npm 发布适配器包：
  - **Codex**（`codex`）：共享技能池 `~/.agents/skills`、`~/.codex/config.toml`、`~/.codex/AGENTS.md`（含 `AGENTS.override.md`）、原生 CLI 插件（写出遵循 Codex 真机白名单的 Agent Plugins `1.0.0` schema，读取端宽进兼容 `1.x`，OpenAI 专属元数据收敛至 `extensions["com.openai"]`）；即使清单带有 `$schema`，管理端也会将标准 `agents/*.md` 编译为 `$CODEX_HOME/agents/*.toml`，并保留用户自建文件。升级与卸载只清理首行标有 `# managed-by: agentweave:<pluginName>` 的过期 TOML 文件，跳过符号链接和 `.toml.bak` 备份。
  - **Claude Code**（`claude`）：`~/.claude/skills`、`~/.claude.json`、`~/.claude/CLAUDE.md`、原生 CLI 插件（支持 `${PLUGIN_DATA}` 自动映射至 `${CLAUDE_PLUGIN_DATA}`）。
  - **Cursor**（`cursor`）：共享技能池 `~/.agents/skills`、`~/.cursor/mcp.json`、`~/.cursor/rules/agentweave.mdc`（自动维护 `alwaysApply: true` 头与区块）、本地目录插件 `~/.cursor/plugins/local/`（清单按白名单过滤 Codex 专属 `interface` 与 `extensions` 字段；子智能体保留 `readonly` 与 `model`；插件 MCP 输出 `mcp.json` 并兼容读取旧版 `.mcp.json`）。
  - **Antigravity**（`antigravity`）：`~/.gemini/config/skills`、`~/.gemini/config/mcp_config.json`、`~/.gemini/GEMINI.md`、目录插件 `~/.gemini/config/plugins/`（原生 `plugin.json` 附官方 v1 `$schema`，兼容识别旧版 `.antigravity-plugin/plugin.json` 并在同步时平滑迁移，标准 MCP 透传 `variables`）。
  - **Pi**（`pi`）：有限支持（`partial`）；支持 `PI_CODING_AGENT_DIR` 环境变量覆盖默认根目录 `~/.pi/agent`；共享技能池 `~/.agents/skills`、`~/.pi/agent/mcp.json`（使用原生 `pi` MCP 变体，支持 `enabled: false`、拒绝不支持的旧版 SSE、校验服务名仅允许 `[A-Za-z0-9_-]`，且省略 stdio 的 `envVars` 及同名 `${VAR}` 透传以避免未设置变量触发 Pi 拒启）、`~/.pi/agent/AGENTS.override.md` / `AGENTS.md`，本地包交付 Skills、`.pi/` 下的 `extensions`/`prompts`/`themes` 以及多平台仓库自带的原生 `package.json` `pi` 声明（自动写入/合并 `package.json` 的 `pi` 字段，存在 `package.json.files` 时按其白名单裁剪非运行期文件并保留 `pi` 声明路径），MCP 自动拆包补发，不强行合成声明式 `hooks.json` 或子智能体。
- **纯 TypeScript 外部平台插件扩展**：
  - Core 与 Web / CLI 共用适配器协议，支持通过 `defineAdapter` 扩展私有或自定义平台，运行时通过 `jiti` 直接加载 TypeScript 入口。
  - 按插件能力分为三档：`full`（完整目录插件，声明 `pluginSpec` 或提供自定义驱动）、`partial`（部分插件，如本地包交付 Skills、MCP 自动拆包补发）、`none`（自动拆包分发 Skills 与 MCP，按 `parent` 追踪归属）。
  - Web「平台」页保留已接入平台卡片（兼具发现导入与分发导出能力）与「添加平台插件」入口；CLI 提供 `agentweave adapter list|search|add|remove`。

## 全局规则（区块托管与平台检查）

- **个人全局规则**：维护一份统一的个人全局规则正文（`store/AGENTS.md`），Web 侧边栏「全局规则」下拆为两个语义清晰的子菜单——**个人规则**（`/instructions`，保留从其他 Agent 导入、保存、分发到平台；从未托管文件导入原文时自动过滤插件规则区块）与**平台规则检查**（`/instructions-inspect`）。
- **平台文件只读查看与残留扫描清理**：支持只读查看本机所有已安装平台的真实全局规则文件（`AGENTS.md` / `AGENTS.override.md` / `CLAUDE.md` / `GEMINI.md` / `agentweave.mdc`），自动扫描其中的 `<!-- agentweave:<pluginName>:start/end -->` 插件规则区块并与各平台实时插件列表比对（标出「生效中」「插件已停用」「已卸载·残留」）。支持单条或一键批量清理已卸载插件残留，清理前先弹出**行级 Diff 预览弹窗**确认，绝不动区块外内容；文件清空时自动删除空文件。
- 分发到本机已安装的支持平台时，仅读写目标文件内的 `<!-- agentweave:start --> ... <!-- agentweave:end -->` 区块，保留区块外原有内容；若目标平台已安装但尚未创建规则文件（如 Cursor 首次写入 `~/.cursor/rules/agentweave.mdc`），自动创建目录与文件。未安装平台不展示不打扰。
- 管理型 CLI 提供 1:1 对应的 `agentweave rules show|set|import|sync|inspect|clean`。

## 发现、导入与分发

- **发现优先级与去重**：本机发现与 GitHub 来源同时发现插件、Skills 与 MCP。插件严格按 ① 标准协议 `agentweave/` → ② 内置 4 家原生格式（按 `agentweave-build.json` 去重） → ③ 已接入外部平台插件顺序发现；跨平台内容相同的资源合并去重；同名但文件存在差异的多平台版本在 Web 本机发现中合并为 1 行展示，点击可展开切换来源平台版本。
- **零噪音展示**：
  - 已导入且内容一致的资源（`status === 'same'`）与平台内置项在 Web 本机发现中完全隐藏、不提供显示开关。
  - 同步预览表隐藏所有「保留」项与平台内置项，且内置项不参与同步；「注意」仅保留真正需人工留意的风险（如超字符上限、缺环境变量、新增 MCP、不支持 hooks 等）。
- **共享技能池（`~/.agents/skills`）**：后台自动通过引用账本（`~/.agentweave/distribution/shared-skills.json`）维护跨平台共享引用，避免单平台移除误删其他平台正在使用的 Skill。
- **插件 Skill 与散装 Skill 撞名治理**：插件包自带 Skill 与本机散装目录（共享池 `~/.agents/skills` 或平台私有目录如 `~/.pi/agent/skills`）同名且指向不同实体时，默认共同保留、绝不静默删改用户或外部工具文件；独立安装器与管理端同步预览均输出明确遮蔽告警与结构化 `skillConflicts`（标明内容差异与外部软链接）。全量同步和单独同步 Skill 都适用此保护。若部分插件读取失败，或单独同步 Skill 时无法读取插件列表，仍可写入独立 Skill。系统会提示并跳过本次散装 Skill 清理。用户主动勾选清理重复副本时，管理端仅清理本次选中范围内的私有副本，保留共享池中的文件。
- **三端统一真实步骤进度（面向人类与 AI 分层）**：远程拉取、原生 CLI 安装、批量同步、GitHub 导入/更新、适配器安装与残留清理均通过统一的 `OperationProgressEvent` 上报真实步骤与耗时（不伪造百分比）；交互终端（TTY 且非 `--json`）使用零外部依赖原生 spinner 与阶段定格，非 TTY 降级为无控制符的逐行日志，`--json` 模式在 `stdout` 与 `stderr` 全程静默以保证脚本和 AI 零干扰解析；Web UI 复用现有 `/ws` 通道按请求 ID 实时展示逐项步骤清单。

### 同步与导入保护

- 旧版插件记录与待恢复记录在原始指纹匹配后升级，保留首次覆盖前的备份；分发账本备份自动去重、不再重复内联组件二进制文件体（旧版膨胀账本在下次同步时自动瘦身），并在同步对齐或被独立安装器接管时自动自愈陈旧路径。导入原生插件时，对序列化、重新读取和编译后的文件树进行比对，检查配置、规则、钩子、子智能体、脚本和执行权限。
- 插件规则正文不得嵌入个人或其他插件的区块标记。管理端记录每个规则区块的归属。卸载拆包插件时仅清理该插件的受管区块，组件冲突未解决时保留原规则。
- 管理端静态读取源码配置中的规则开关，优先使用插件目录和所属包的设置，再读取仓库根配置。无法静态判断时提示并跳过全局规则写入，不执行导入的配置脚本；检测到源码配置声明了跨仓聚合 `imports` 时提示先构建或从 Release 归档导入完整合包产物。
- Pi 管理端同步和独立构建共用扩展注册与清单合并逻辑，支持只含 Pi 扩展的插件，保留扩展依赖的共享文件及执行权限。

## Core 构建与独立安装器（`@agentweave/core` + `@agentweave/install`）

- `@agentweave/core` 提供 `defineConfig`、`defineAdapter`、`agentweave-core build`、`agentweave-core update` 与 `agentweave-core pack`：
  - **多仓库标准插件与纯 Skills 仓构建期聚合（`imports`）**：支持将按不同层级或场景维护的多个独立标准插件仓库及存量纯 Skills 仓库在构建阶段单层扁平合包为单一插件（不做子包递归传递依赖、不跨语言代管远程子仓依赖安装、不做单装与合包同机互斥检测）。版本声明对齐 npm SemVer（精确版本、范围版本、主版本号、可选 `tagPrefix` 子包前缀标签及 `#ref`），同时在 `plugin.json` 支持 `protocolVersion` 与 `agentweave`（`engines.agentweave`）兼容范围守门（编译至原生目标清单时自动剥离）。拉取上游时优先免限流直拉匹配版本 Tag 的 GitHub Release `agentweave-dist.tar.gz`（内置 `.agentweave-source/<pluginName>/` 预构建标准快照层），未发布 Release 的仓库回退原生 Git 按需提取：优先读取标准 `agentweave/` 插件目录；若上游不含 `plugin.json`，自动按优先技能容器规则（根 `SKILL.md` → `skills/`、`.agents/skills/`、`.claude/skills/` 等标准容器及 `skills.sh.json` 路径 → 5 层有界兜底递归，不耦合读取外部 `skills-lock.json`）识别纯 Skills 源且不混入上游业务代码。通过 `agentweave-lock.json` 与 `~/.agentweave/cache/imports/`（`AGENTWEAVE_CACHE_DIR`）按不可变摘要固化快照（二次构建零网络请求，`update` / `build --update` 刷新版本），支持不入库的 `agentweave.local.*` / `--override` 本地目录映射与本地 `prepare` 钩子。合并时支持 `include` 严格白名单挑选（指定 ID 不存在时报错）与 `exclude` 黑名单剔除，上游同名组件冲突默认报错，根级资产隔离至 `_modules/<namespace>/` 并全字段重写 MCP（`command`/`args`/`env`/`options.<target>.cwd`）与 Hooks 的 `${PLUGIN_ROOT}` / `./` 路径及 `${PLUGIN_DATA}/<namespace>` 子目录，聚合仓顶层 `agentweave/` 规则置顶统筹并可覆盖同名组件。
  - **约定目录守门**：`agentweave/` 下的 `rules/`（仅单层 `*.md`）、`agents/`（仅单层 `*.md`）、`skills/`（含 `SKILL.md` 的技能目录）与 `hooks.json` 严格按约定扫描，不合规文件仅输出警告不报错，且不会归入 `assets` 或平台产物。
  - **跨平台条件规则与双向还原**：标准 `rules/*.md` 支持通用 YAML frontmatter（`description`、`globs`、`alwaysApply`）并兼容旧版 `<!-- agentweave:cursor ... -->` 注释指令；构建到 Cursor 转为 `.mdc`，构建到 Antigravity 时常驻规则合并为 `rules/AGENTS.md`、条件规则输出为 `rules/<name>.md`（`trigger: glob | model_decision | manual`），并支持 Cursor / Antigravity 产物无损还原回标准源码。
  - **子智能体与标准运行期 Hooks**：`agents/*.md` 支持跨平台 frontmatter 翻译（`model` 与 `readonly: true` 自动映射 Claude / Antigravity / Cursor，Codex 编译为受管 `.toml` 文件通过 `copy-files` 安全写入 `$CODEX_HOME/agents/`）；`hooks.json` 对齐 Agent Plugins 1.1.0 最小公约数（`SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`Stop`），自动编译为 Codex / Claude Code / Cursor / Antigravity 原生钩子配置（各平台 `.target/` 私货目录仍可覆盖），Pi 等异构平台保持有限支持并输出提示；MCP 与 Hooks 统一支持 `${PLUGIN_ROOT}`（自动映射 `${CLAUDE_PLUGIN_ROOT}` / `${CURSOR_PLUGIN_ROOT}` / Antigravity 相对路径）与 `${PLUGIN_DATA}`（Claude Code 自动映射为 `${CLAUDE_PLUGIN_DATA}`）。
  - **插件数据目录**。插件升级可以替换 `${PLUGIN_ROOT}` 中的代码。MCP 与 Hooks 中的 `${PLUGIN_DATA}` 按目标声明保留或映射（如 Claude Code 映射为 `${CLAUDE_PLUGIN_DATA}`），目录的创建、保留和清理由宿主决定。目标未声明 `pluginSpec.supportsPluginData: true`（如 Cursor）或 MCP 拆包分发时，若产物引用该变量，构建与管理端同步提示作者准备备用缓存路径。
  - **Hooks 工具别名**。`PreToolUse` 和 `PostToolUse` 的 `matcher` 按顶层 `|` 分支识别完整别名，按目标适配器的 `pluginSpec.hookToolAliases` 替换。普通正则分支不变。任一别名未映射，或便携格式无法表达筛选条件时，该处理器对所有工具触发，并提示在脚本中检查 `tool_name`。原生文件覆盖标准配置时，以实际分发的文件为准。
  - **全局规则区块降级（安装器与管理端一致）**：`agentweave.config.ts` 的 `rules?: boolean | { fallbackToInstructions?: boolean }` 默认开启。混合插件在不支持原生插件规则的平台（Codex / Claude Code / Pi）上，无论通过 `@agentweave/install` 安装还是通过 `@agentweave/cli` / Web 中央仓库同步，均会自动以 `<!-- agentweave:<pluginName>:start/end -->` 写入目标全局规则文件（含 `globs` 范围标注，单文件直接写正文，多文件按 `## 文件名.md` 拼接），并在规则移除或插件卸载时自动清理残留区块。纯 `rules` 插件在不支持空包的平台上直接跳过不报错，不单独写入规则区块。
  - 输出多平台成品包、可选 `marketplace.json` 及含声明式安装步骤（`native-cli`、`copy-dir`、`copy-files`、`copy-skills`、`merge-json`、`register-json-array`、`upsert-instruction-block`）的 `agentweave-build.json`；打包 `agentweave-dist.tar.gz` 时按文件内容 SHA-256 自动去重（重复文件以单份内容存入 `.agentweave-blobs/<sha256>` 并附带 `.agentweave-archive.json` 索引，归档内清单升级为 `version: 3` 以提示旧版安装器升级），消费端解包时共享内存引用按需展开（安装器跳过 `.agentweave-source/`，向后兼容旧版非去重归档）。
- `@agentweave/install`（`npx @agentweave/install <repo|dir> ...`、`uninstall` 与 `cleanup [-t AGENT ...] [--all] [--dry-run] [--yes] [--json]`）零运行时依赖，支持安装、升级自动清理过期规则区块、按插件名和平台调用对应适配器执行卸载，以及清理已核实的旧插件或临时目录残留；裸仓库自动路由在试探 GitHub Release 直链遇到瞬态网络/5xx 故障时自动重试（404 不重试），若回退默认分支后仍无 `agentweave-build.json` 则准确透出试探失败原因，或在 404 场景下兜底查询一次 GitHub Releases API 识别自定义 `*.agentweave.tar.gz` 资产。

- 插件写入与卸载同管理端同步共用用户级写入锁。重复安装时，已有目录内的文件内容和执行位全部一致则跳过目录替换；普通目录整树替换遇到宿主子目录句柄占用（`EPERM` / `EBUSY`）时自动回退为可回滚的原地增量文件同步。独立目标安装失败不阻断其他目标，失败结果写入 `failures`，命令以非零状态退出。
- 写操作完成后会顺手静默清理已核实的残留目录，同时提供 `npx @agentweave/install cleanup`、管理型 CLI `agentweave plugin cleanup` 以及 Web「平台」页清理弹窗进行手动预览与确认清理。
- 管理端检测到上次分发后的插件内容被外部修改时，默认保留当前平台版本，允许用户重新导入或明确覆盖。独立安装器更新 Pi 注册时，核验同名管理端包的归属并保留注册选项；安装、升级或卸载成功后自动清理 `~/.agentweave/distribution/<target>.json` 及 `.pending` 中陈旧的对应插件账本记录。未核验的目录链接及断链不作为规则残留清理。

## Web 与管理型 CLI（1:1 对标）

- Web 采用清晰的分组导航：**资源库（插件 / Skills & MCP）**、**全局规则（个人规则 / 平台规则检查）**、**发现与导入（本机发现 / GitHub 来源）**、**平台**、**设置**；保存中央资源仅等待轻量刷新，同步状态与 GitHub 检查后台静默更新。
- 管理型 CLI（`agentweave`）与 Web 能力 1:1 对齐，所有读写查询均支持 `--json` 与非交互参数（`--yes` / `--apply`），便于终端脚本与 AI Agent 直接调用。

安装与接入方式见 [README](../README.md) 与内置 [AI Skills](../agentweave/skills/)。
