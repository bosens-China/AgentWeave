# AgentWeave 产品需求

AgentWeave 是面向本机用户级全局配置的 **AI-First** Agent 资源管理平台与跨平台插件标准工具链，由四块正交能力组成：

1. **统一标准协议（`@agentweave/protocol`）**：定义中立插件目录规范、标准 MCP 模型、统一纯 TypeScript 平台适配器协议（`defineAdapter`）与自描述构建安装清单（`agentweave-build.json`）。根导出严格不含 `node:*` 依赖。
2. **Core 构建核心（`@agentweave/core`）**：类 Vite 工程体验（`agentweave/` + `agentweave.config.ts`），支持多仓库构建期聚合（`imports`）、本地 / CI 一次性编译多平台成品包并打包内容去重的 Release 归档（`agentweave-dist.tar.gz`），同时配套官方 Composite GitHub Action（`actions/release/action.yml`）。
3. **独立安装器 CLI（`@agentweave/install`）**：面向单插件终端消费者的零外部运行时依赖 `npx` 包；无状态、不建立中央仓库，严格消费 `agentweave-build.json` 直接安装、卸载或清理到本机全局平台。
4. **AI-First 管理型 CLI 与官方 Skill（`@agentweave/cli` + `agentweave/skills/`）**：彻底移除本地 Web UI 与 HTTP/WS 服务端，聚焦 **「确定性 CLI 底座 + AI 编排 Skills + 跨平台分发」** 最小闭环——CLI 封装重复易错的跨平台底层机械操作（路径发现、TOML/JSON/MDC 读写、内容哈希复制、轻量账本、全景盘点与安全清理），Skills 沉淀跨平台协议差异与最佳实践配方（第三方 Hook 跨平台调研与桥接转化、全平台常驻规则冲突与翻译审查、非标准仓归一化等），由人类表达意图并审批变更，AI Agent 围绕 `~/AgentWeave/store/` 与 `inspect` / `sync` / `prune` 完成编排执行。

### 双入口定位与边界

- **按场景分轨**：只需一键安装单个跨平台插件而不建中央仓库的用户使用 `npx @agentweave/install`；需要长期维护本机多 Agent 全局规则、Skills、MCP、插件版本一致性及无插件包平台拆包分发的用户使用 `@agentweave/cli` + 官方 Skill。
- **一句话装远程仓库的自动路由**：当 AI 收到「从 GitHub 仓库安装全局 Skill/MCP/插件」请求时，若检测到本机已安装 `agentweave` CLI 且启用中央仓库 `~/AgentWeave/store/`，默认先经 `github preview` / `github add`（非标准仓由 AI 浅克隆检索并归一化写入 `store/`）入库，再按需通过 `policy only/exclude` 持久化平台限定并执行 `sync` 分发；遇到重名冲突、可执行 MCP/Hooks/密钥变量或 `prune` 删除时暂停确认；仅在未启用中央仓库或用户坚持无状态直装时走 `@agentweave/install`（已启用中央仓库时提示可装后 `import` 收编）。
- **确定性同步与显式清理**：中央仓库 `~/AgentWeave/store/` 是管理端唯一权威源（SSOT）。`sync` 对中央仓库内存在的资源执行确定性单向新增与覆盖（即使目标曾被外部修改或由 `@agentweave/install` 安装），不再阻断覆盖，也绝不隐式删除未纳管本地项；不在中央仓库中的非内置冗余项统一在 `untracked` 中汇报，交由人类审阅后选择导入或通过 `prune` 显式清理。

## 使用范围与非目标

- **范围内**：本机用户级全局配置；内置 5 个官方平台（核心 4 平台 **Codex、Claude Code、Cursor、Antigravity**，外展平台 **Pi** 有限支持）；纯 TypeScript 外部平台适配器扩展；共享技能池（`~/.agents/skills`）；GitHub 远程发现与更新；基于用户自有 Git 仓库的可选跨设备同步与轻量守护进程；官方 Release Composite GitHub Action。
- **非目标**：
  - 不提供本地 Web 管理台、HTTP API、WebSocket 服务或跨平台托盘 GUI 程序，不搭建官方托管同步服务器。
  - 不支持项目级（具体业务代码仓库内）分发或安装。
  - 不使用符号链接进行跨平台分发（全程采用真实目录复制，结合哈希跳过与 Windows 原地增量回退）。
  - 独立安装器 CLI 不编译未经过 Core 构建的源码仓库；管理端 CLI 不引入 `store/hooks/` 全局 Hook 托管，也不在代码内硬编码脆弱的第三方非标准插件或私有 Hook 逆向转换（由 AI 依据 `inspect` 盘点结果与官方 Skill 配方自行完成转化、桥接与验证）。

## 中立中央仓库（`~/AgentWeave/store/`）

默认位于 `~/AgentWeave/store/`（可通过 `--root` 或 `AGENTWEAVE_HOME` 覆盖）：

- **全局规则**：`store/AGENTS.md`（纯 Markdown 正文，不含受管注释标记）。
- **Skills**：`store/skills/<id>/SKILL.md` 及附属文件与可执行权限。
- **MCP**：`store/mcp.json`（基于 MCP `2026-07-28` 的 `stdio` 与 `streamable-http` 并兼容旧版 `sse`，统一 `${VAR}` / `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` / `enabled` / `options.<targetId>`；Codex 风格可选放行白名单 `envVars` 仅写入 Codex `env_vars`，其余 stdio 目标默认继承父进程环境变量，不将 `envVars` 展开为字面模板）。
- **插件**：`store/plugins/<id>/`（导入常规内置平台插件时自动无感归一化为标准协议，并将平台专有 MCP 字段保入 `options.<targetId>`；语法合法前提下忽略无意义的 JSON 缩进/键序与换行差异，损坏的 JSON 绝不忽略）。
- **差异分发策略**：`store/sync-policy.json`（可选，`version: 1`；声明平台级黑名单 `targets.<agent>.exclude` 与资源级白名单 `resources.<kind:id>.only`，遇未知高版本安全拒绝覆写并提示升级）。
- **外部平台适配器**：`adapters/<id>/`（纯 TypeScript 模块或预编译 `.js`/`.mjs` npm 包）。

## 官方内置平台与外部适配器

管理端和独立安装器仅凭可执行程序或桌面应用识别官方平台（不凭残留配置目录触发 `--all`；未检测到时可通过 `--target` 显式指定）。5 个官方适配器统一收口于根级私有包 `adapters/`（零第三方依赖），由三端 `tsdown` 内联打包：

- **Codex**（`codex`）：共享技能池 `~/.agents/skills`、`~/.codex/config.toml`、`~/.codex/AGENTS.md`（含 `AGENTS.override.md`）、原生 CLI 插件（写出遵循官方客户端真机白名单的 Agent Plugins `1.0.0` schema，读取端宽进兼容 `1.x`，OpenAI 专属字段收敛至 `extensions["com.openai"]`；正确识别 Windows `\\?\` 路径下的内置插件）。标准 `agents/*.md` 编译为首行带 `# managed-by: agentweave:<pluginName>` 标记的受管 `.toml` 写入 `$CODEX_HOME/agents/`，升级与卸载不碰用户自建文件、符号链接及 `.toml.bak`。
- **Claude Code**（`claude`）：`~/.claude/skills`、`~/.claude.json`、`~/.claude/CLAUDE.md`、原生 CLI 插件（`${PLUGIN_DATA}` 自动映射为 `${CLAUDE_PLUGIN_DATA}`；区分并透传 `managedBy: 'builtin' | 'account'`）。
- **Cursor**（`cursor`）：共享技能池 `~/.agents/skills`、`~/.cursor/mcp.json`、`~/.cursor/rules/agentweave.mdc`（自动维护 `alwaysApply: true` 头与受管区块）、本地目录插件 `~/.cursor/plugins/local/`（清单按白名单过滤 Codex 专属 `interface` 与 `extensions`；子智能体保留 `readonly` 与 `model`；插件 MCP 输出 `mcp.json` 并兼容读取 `.mcp.json`）。
- **Antigravity**（`antigravity`）：`~/.gemini/config/skills`、`~/.gemini/config/mcp_config.json`、`~/.gemini/GEMINI.md`、目录插件 `~/.gemini/config/plugins/`（原生 `plugin.json` 附官方 v1 `$schema`，兼容识别并平滑迁移旧版 `.antigravity-plugin/plugin.json`，MCP 透传 `variables`）。
- **Pi**（`pi`，`partial` 有限支持）：支持 `PI_CODING_AGENT_DIR` 覆盖 `~/.pi/agent`；共享技能池 `~/.agents/skills`、`~/.pi/agent/mcp.json`（原生 `pi` 变体，支持 `enabled: false`、拒绝旧版 SSE、校验服务名仅允许 `[A-Za-z0-9_-]`，省略 stdio `envVars` 及同名 `${VAR}` 透传）、`~/.pi/agent/AGENTS.override.md` / `AGENTS.md`；本地包交付 Skills、`.pi/` 下的 `extensions`/`prompts`/`themes` 与 `package.json` `pi` 声明（支持仅含扩展的插件，存在 `package.json.files` 时按白名单裁剪非运行期文件），MCP 自动拆包补发，不强行合成声明式 `hooks.json` 或子智能体。
- **外部平台适配器（`defineAdapter`）**：按插件能力分为 `full`、`partial`、`none` 三档，支持纯 TS（`jiti` 加载）与预编译 ESM npm 包；通过 `agentweave adapter list|search|add|remove` 管理。

## AI-First CLI 核心原语（`inspect` / `sync` / `prune`）

### 1. `inspect`（只读本机盘点、全局 Hooks 发现与体检诊断）

- 命令：`agentweave inspect [AGENT ...] [--target AGENT ...] [--kind KIND ...] [--all] [--raw] [--json]`
- 纯只读：绝不写入 `agentweave-settings.json`、`localSnapshot` 或目标平台文件。
- 默认严格过滤 `managedBy === 'builtin'`（含 Codex Windows `\\?\` 内置、Claude 内置与 `BUILTIN_MCP_RULES`）及 Claude `managedBy === 'account'`，保留本机所有非内置/非账号的 `plugin`、`skill`、`mcp`、`instructions`（含 `status: 'new' | 'conflict' | 'same'`）并返回精确磁盘路径 `physicalPath`、读取平台 `readers`、差异元数据、全局规则快照与 `issues`。传入 `--all` 时额外返回被过滤项并在 `filtered: { builtin, account }` 中统计。
- **全局 Hooks 只读盘点**：自动扫描已检测平台的用户级全局 Hooks（Antigravity `~/.gemini/config/hooks.json`、Cursor `~/.cursor/hooks.json`、Codex `~/.codex/config.toml` `[[hooks.*]]` 及 `~/.codex/hooks.json`、Claude Code `~/.claude/settings.json` `hooks`），汇报各平台 Hook 路径、事件列表与命令概览（格式异常时温和记入 `issues` / `warnings`，绝不改写）。
- **跨平台插件能力落差与 GUI 桌面端 `PATH` 体检**：诚实识别并汇报同一插件在多平台的真实能力差异（如部分平台具备 hooks / extension / rules，另一些平台仅落盘 Skills），并在检测到 MCP 或全局 Hook 使用裸 `node` / `npx` / `python3` / `python` 且当前环境走 `fnm` / `nvm` / `volta` / `asdf` / `mise` / `pyenv` 时输出非阻断警告，避免 GUI 桌面客户端（Cursor / Antigravity）静默失效。

### 2. `sync`（确定性单向 Add + Overwrite 与软链接规范化）

- 命令：`agentweave sync <AGENT> [KIND ...] [--resource KIND:ID ...] [--apply] [--yes] [--json]` 与 `agentweave sync --all [--target AGENT ...] [KIND ...] [--resource KIND:ID ...] [--apply] [--yes] [--json]`
- **单向权威覆写与软链接规范化**：对中央仓库中存在的 `plugin` / `skill` / `mcp` / `instructions`，目标缺失则 `add`，内容或版本不同则直接 `overwrite`（不再阻断外部修改或独立安装器写入的插件）。若目标 Skill 目录（共享池或平台私有目录）本身是符号链接（`lstat().isSymbolicLink()`，如旧 `skillshare` 遗留），即使内容哈希一致也一律视为需要规范化并替换为真实目录副本——仅 `unlink` 软链接本身，绝不删改外部指向目标。仅保护 `builtin`、`account`、`unverified-bundle`、已停用插件及 `BUILTIN_MCP_RULES` / 无法解析的原生 MCP。
- **禁止隐式删除，汇总 `untracked`**：`sync` 绝不隐式删除不存在于中央仓库或被策略排除的本地插件、MCP、全局规则或散装 Skill；所有不在中央仓库中或受策略排除的非内置、非账号项统一返回至 `SyncPlan.untracked[]`（标明 `not-in-store`、`excluded`、`plugin-shadowed-skill` 或 `orphaned-rule-block`），由 AI 汇报给用户决定导入或通过 `prune` 显式清理。
- **差异分发策略与共享池自动分流（`agentweave policy`）**：默认中央仓库全部资源同步至全部平台；可通过 `agentweave policy exclude <AGENT> <KIND|KIND:ID ...>` 配置平台黑名单，或 `agentweave policy only <KIND:ID> <AGENT ...>` 限定资源仅发往指定平台（`exclude` 优先级高于 `only`）。若某独立 Skill 被任意共享池消费平台（Codex / Cursor / Pi）排除，`sync` 自动将其退出 `~/.agents/skills/` 共享池并分别写入其余允许平台的私有技能目录（如 `~/.codex/skills/`、`~/.cursor/skills/`、`~/.pi/agent/skills/`），共享池旧副本标为 `excluded` 交由 `prune` 清理。
- **轻量分发账本（移除 `backup` 恢复）**：`~/.agentweave/distribution/<target>.json` 移除 `backup`、`nativeMcp` 与 `origin: 'replaced'`，仅保留 `{ owners, path, hash, origin: 'created' | 'reused', detached? }` 轻量元数据；读写时自动剥离历史膨胀备份字段，使旧版 15 MB+ 账本自动瘦身至 1 KB 以内。
- **全局规则区块、首次原地包裹与全景常驻盘点**：继续通过 `<!-- agentweave:start --> ... <!-- agentweave:end -->` 托管个人规则，不破坏区块外第三方内容或 `<!-- agentweave:<plugin>:start/end -->` 插件规则块；当目标文件尚无受管块、且剥离插件块与 `.mdc` 头后的正文与中央 `store/AGENTS.md` 等价时，原地包裹既有正文，绝不追加重复副本。配套 `agentweave rules show|set|import|sync|inspect|clean`，其中 `rules inspect` 提供全平台常驻规则全景盘点——除受管主文件与插件区块外，同时列出非受管常驻规则（`extraRuleFiles`，如 Cursor 其他 `alwaysApply: true` `.mdc` 与 `AGENTS.override.md`）、插件自带独立规则文件（`pluginRuleFiles`，如 Antigravity `plugins/*/rules/*.md`、Cursor `plugins/local/*/rules/*.mdc`）及 `lineCount` / `byteLength` 体量估算（默认省略大段原文，传 `--raw` 获取全文）。
- **真实复制与安全并发**：写入与卸载共用用户级锁 `underSyncLock`；内容与执行权限一致时跳过目录替换；Windows 遇子目录句柄占用（`EPERM` / `EBUSY`）自动回退为可回滚的原地增量文件同步；耗时命令在 TTY 输出原生步骤进度，非 TTY 逐行输出，`--json` 模式全程静默。

### 3. `prune`（显式冗余清理）

- 命令：`agentweave prune [AGENT ...] [--all] [--target AGENT ...] [--kind KIND ...] [--resource KIND:ID ...] [--clean-shared] [--dry-run] [--apply] [--yes] [--json]`
- 默认只读预览（`PrunePlan`，`dryRun: true`）；仅在显式传入 `--apply` 且经确认或 `--yes` 后于 `underSyncLock` 与 `revision` 校验下执行删除（`PruneResult`）。
- **清理范围**（严格排除 `builtin`、`account`、`unverified-bundle`、`BUILTIN_MCP_RULES` 与不可解析配置）：
  1. 不存在于 `store/plugins/` 或被 `sync-policy.json` 排除的多余插件（含原生 CLI 卸载及 Codex 受管子智能体、目录插件、Pi 本地包）；
  2. 不存在于 `store/mcp.json`（且非插件拆包持有）或被策略排除的多余 MCP；
  3. 不存在于 `store/skills/` 或被策略排除的平台私有散装 Skill，以及被已安装插件同名遮蔽的重复散装副本（遇软链接/目录联接仅 `unlink`，绝不删除指向目标；按策略分流至私有目录的受允许 Skill 受保护不误删）；
  4. **共享技能池（`~/.agents/skills/`）**：单目标默认保守跳过（记入 `skipped`，`reason: 'shared-in-use'`），显式传 `--clean-shared` 才清理；传 `--all` 或选定目标覆盖全部已检测共享池消费平台时，自动进入统一共享池清理模式（`unifiedSharedPool: true`），一并清理不在中央仓库或已按策略退出共享池（`reason: 'excluded'`）的共享 Skill；
  5. 全局规则文件中 `status === 'orphaned'` 的残留 `<!-- agentweave:<plugin>:start/end -->` 区块，以及被策略排除时的个人受管规则块 `<!-- agentweave:start/end -->`（不碰第三方块，文件清空时删除空文件）。
- **其余精简聚焦后的管理命令**（`status`、`init`、`import`、`list`、`show`、`remove`、`rules`、`plugin cleanup`、`targets`、`adapter`、`policy`、`remote`、`github`、`build`、`update`、`pack`、`capabilities`、`check-update`、`self-update`）保持可用；已移除与 AI 原生文件读写、`inspect` 或 `policy` 重叠的冗余命令（`scan`、`source`、`create`、`save`、`profile`、`distribute`）及早期 `codex/` / SQLite 历史迁移逻辑。所有命令支持 `--json`（出错时输出 `{ ok: false, error: { code, message, hint? } }` 并以非零退出码退出）；`status`、`inspect`、`rules inspect` 与 `github preview` 默认输出精简 JSON（传 `--raw` 获取完整正文/文件）；`plugin cleanup` 默认只读预览（传 `--apply --yes` 执行清理）；`self-update` 自动识别全局包管理器（`npm`/`pnpm`/`bun`/`volta`/`yarn v1`，拒绝开发仓与 `npx` 临时缓存）按注册表精确版本原地升级，并在原已开启开机守护时交由新版二进制平滑重启。
- **可选跨设备 Git 同步与轻量守护进程（`agentweave remote`）**：
  - 默认关闭、按需启用，一次仅支持绑定一个自有 Git 仓库（已绑定时仅预览同仓库返回 `already-linked`，传入不同仓库、无参调用或追加 `--apply` 明确报错提示先 `disconnect`），未绑定时对现有本机工作流零影响；认证复用本机 Git 凭证（后台强制 `GIT_TERMINAL_PROMPT=0` 防卡死）。提供 `remote config` 持久化修改轮询间隔（严格校验 `15 ~ 86400` 秒整数）、自动推送、自动分发、同步删旧、桌面通知与私有仓密钥放行（`--allow-secrets`/`--no-allow-secrets`）等开关。
  - `.git` 位于 `~/AgentWeave/` 根目录，通过白名单 `.gitignore` 仅追踪 `store/**`、`.gitignore` 与 `.gitattributes`（强制 LF 换行并关闭 `autocrlf`/`filemode` 保障 Windows 与 macOS 可执行位一致），彻底隔离 `agentweave-settings.json`、锁文件与 `adapters/`；`.agentweave-index.json` 格式化稳定排序以减少并发合并假冲突。
  - 首次接入或新机加入（`remote init`）在显式传参时默认只读预览，在交互终端无参调用时提供自然引导向导（支持 `owner/repo` 简写协议选择、空 `store/` 已有旧配置防呆提示与收尾顺手引导开机自启）；按语义比对远端与本地 `store/`，非冲突项自动并集（`AB + BC → ABC`），内容冲突项支持批量/逐项裁决（`sync-policy.json` 冲突键为 `policy:sync-policy`）；冲突解决（`remote resolve`）引入 `git merge-base` 三路合并防已删资源复活；推送前自动扫描根目录与插件内 `mcp.json` 及文本文件中的疑似明文密钥（阻断提示改用 `${VAR}`，支持 `--allow-secrets` 放行），并对含单系统绝对路径的 MCP 输出非阻断提示。
  - 稳态同步与保险分发：`sync` 保持纯本机分发不碰网络；拉取或分发时只处理当前系统可安全执行的项，遇到含异系统绝对路径的 `stdio` MCP 自动跳过并将告警持久化至 `runtime.lastWarnings`（可通过 `remote status --json` 查看）交由用户或 AI 适配；CLI 写入 `store/` 后按 `autoPush` 自动推送，拉取新提交时精准清理远端明确删除的资源及本次 `sync-policy.json` 变更中新变成 `excluded` 的旧副本（不碰本机其他未纳管项），再自动分发；遇到合并冲突时立即 `git rebase --abort` 保持 `store/` 完整，记录冲突状态并触发零依赖系统原生桌面通知（macOS `osascript`、Windows PowerShell Toast、Linux `notify-send`，按通知键去重防刷屏），由用户或 AI 通过 `remote resolve` 处理。
  - 轻量后台守护（`remote watch`，30 秒纯本地心跳驱动自适应 `git ls-remote` 轮询：基线默认 60 秒，10 分钟无变更降档 5 分钟、40 分钟无变更封顶 15 分钟；原生零依赖检测锁屏与休眠并自动停止联网，解锁或唤醒立即同步并恢复活跃档；监听 `store/` 本地编辑 1 分钟防抖自动推送；`autoPush: false` 时严格只拉不推；不可自愈错误提醒 1 次即暂停空转重试，临时网络异常按 5 分钟 → 25 分钟 → 1 小时阶梯重试 3 次，仍失败后提醒 1 次并暂停空转，直到唤醒/解锁/重启或本地改动时恢复）与系统原生开机自启（`remote autostart enable|disable|status`，macOS `launchd` / Linux `systemd --user` 自动快照当前终端 `PATH` + 常见目录兜底并解析 `fnm_multishells` 持久路径，Windows 计划任务无窗 `.vbs` 启动，修改 `--interval` 同步持久化）均为可选开关，随时可通过 `remote disconnect` 解除绑定并保留本地 `store/`。
- **官方 Skill 赋能配方（`agentweave/skills/agentweave-cli/`）**：内置「第三方 Hook 跨平台调研与转化配方」（沉淀 Claude Code / Codex / Cursor / Antigravity Hook I/O 协议速查表及 fail-open 桥接五步工作流）与「全平台常驻规则冲突与翻译审查配方」（配合全景 `rules inspect` 输出对比矩阵、翻译非中文规则并标记语义冲突与跨平台不对称项）。

## Core 构建、独立安装器与官方 GitHub Action

- **外部标准协议冻结（1.0 Additive-Only）**：自 `1.0.0` 起冻结 `plugin.json`、`mcp.json`、`hooks.json`、`rules/`、`agents/`、`agentweave-build.json`（本地 `version: 2`、去重归档 `version: 3`，`installApiVersion: 1`）、`agentweave-lock.json` 与 `agentweave-dist.tar.gz` 消费契约，后续仅允许向后兼容的增量演进，并持续兼容 `0.7.x` 下游构建仓库。冻结前已完成协议守门加固：`getCoreVersion()` 直接使用内联 `CORE_PACKAGE_VERSION`、`SUPPORTED_PLUGIN_PROTOCOL_VERSIONS = [1, 2]` 确立基线、`pending-cleanup.json` 与 `agentweave-lock.json` 遇到未来未知版本时安全跳过或提示升级而不覆盖。
- **`@agentweave/core` 构建与多仓聚合**：
  - 支持单层扁平多仓库聚合（`imports`）：同时支持标准 `agentweave/` 仓与存量纯 Skills 仓，支持 SemVer / `tagPrefix` / `#ref`、`include` 白名单与 `exclude` 黑名单、免限流直拉 Release `.agentweave-source/` 快照并回退 Git 按需提取、`agentweave-lock.json` 不可变缓存、`agentweave.local.*` / `--override` 本地联调、`_modules/<namespace>/` 根级资产隔离及 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` 重写。
  - 支持跨平台条件规则（YAML frontmatter `description`/`globs`/`alwaysApply`，不支持原生规则的平台默认降级写入全局规则区块）、子智能体（`agents/*.md`）与标准运行期钩子（`hooks.json` 对齐 Agent Plugins 1.1.0 五类事件及 `@shell`/`@file`/`@read`/`@mcp`/`@web` 工具别名）。
  - 打包 `agentweave-dist.tar.gz` 按文件内容 SHA-256 去重（`.agentweave-blobs/` + `.agentweave-archive.json`），消费端按需展开并向后兼容旧版非去重归档。
- **`@agentweave/install` 独立安装器**：零外部运行时依赖，提供安装、卸载（`uninstall`）与残留清理（`cleanup`），支持自动免限流试探 GitHub Release 直链（网络/5xx 重试，404 快速回退主分支或补查 `*.agentweave.tar.gz` 资产）；写操作后同步清理旧账本条目与已核实残留目录。
- **官方 Composite GitHub Action（`actions/release/action.yml`）**：供插件仓库以 `bosens-China/AgentWeave/actions/release@v1` 直接复用，封装 Node.js 初始化、`npx @agentweave/core build --pack --json` 与 `gh release upload --clobber`（支持 `dir`、`core-version`、`node-version`、`targets`、`out-dir`、`plugin-version`、`pack-out`、`update`、`upload-release`、`release-tag`、`create-release`、`token` 输入，以及 `archive-path`、`out-dir`、`sha256` 输出），全部输入经环境变量传递以杜绝 shell 注入。

安装与接入方式见 [README](../README.md) 与内置 [AI Skills](../agentweave/skills/)。
