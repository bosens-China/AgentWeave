---
name: agentweave-cli
description: Use the AI-First AgentWeave management CLI (`@agentweave/cli` / `agentweave`) to inspect local agent configurations (`inspect`), organize and maintain the central standard-protocol store (`~/AgentWeave/store/`), install remote GitHub Skills/MCP/plugins into the central store (`github preview` / `github add`), deterministically sync Skills, MCP servers, global rules (`AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / Cursor `.mdc`), and plugins across local AI coding agents (Codex, Claude Code, Cursor, Antigravity, Pi, and external adapters) (`sync` + `policy`), and explicitly prune untracked redundancies (`prune`). Trigger whenever auditing local agent configs, importing or normalizing resources into `~/AgentWeave/store/`, handling user requests to install global Skills/MCP/plugins from a GitHub repo or URL on a machine with a central store, syncing global rules or cross-platform resources, configuring differential distribution policies, inspecting or cleaning orphaned plugin rule blocks (`rules inspect` / `rules clean`), or cleaning verified old plugin or temp directory residuals (`plugin cleanup`).
---

# AgentWeave 管理端 CLI（AI-First）

`@agentweave/cli`（命令行 `agentweave`）是面向本机用户级全局配置的 **AI-First** 管理工具，以中立中央仓库（默认 `~/AgentWeave/store/`）作为唯一权威源（SSOT），围绕 **`inspect`、`sync`、`prune`** 三枚正交原语完成跨平台盘点、确定性同步与显式清理。

> **技能边界**：
>
> - 本 Skill（`agentweave-cli`）负责**本机多 Agent 全局配置管家**：使用 `inspect` 只读盘点本机各平台资源、将标准或第三方配置整理写入中央仓库 `~/AgentWeave/store/`、通过 `sync` 确定性单向同步分发（含无插件包平台拆包），以及在人类确认后用 `prune` 显式清理冗余项。
> - 如果你要**编写 `agentweave/` 跨平台插件源码、配置 `agentweave.config.ts`、编写社区平台适配器（`defineAdapter`）、用 `@agentweave/core` 构建成品包、使用官方 Composite GitHub Action 发布 Release，或通过 `npx @agentweave/install` 无状态一键安装/卸载单个插件（不建中央仓库）**，请使用 `agentweave-core` Skill。

---

## 核心工作流（AI Agent 标准编排）

日常接管用户本机多 Agent 配置时，严格按以下四步执行：

1. **只读盘点（`inspect --json`）**：运行 `agentweave inspect --json` 获取各已检测平台上的非内置、非账号同步资源列表、精确磁盘路径 `physicalPath`、中央仓库对比状态（`new` / `conflict` / `same`）、全局规则文件快照与异常列表。该步骤纯只读，不修改任何配置文件。
2. **整理并写入中央仓库（`~/AgentWeave/store/`）**：
   - 标准可识别的插件、Skill、MCP 与全局规则：直接使用 `agentweave import`、`agentweave rules import --save`、`agentweave create` 或 `agentweave save` 入库。
   - 非标准第三方插件目录、需要裁剪合并的配置或损坏文件：由 AI 直接读取 `inspect` 返回的 `physicalPath`，按标准协议格式（`store/AGENTS.md`、`store/skills/`、`store/mcp.json`、`store/plugins/`）整理并写入中央仓库。
3. **确定性单向同步（`sync`）**：先运行 `agentweave sync --all --json` 预览，确认后执行 `agentweave sync --all --apply --yes --json`。`sync` 对中央仓库中存在的资源一律执行确定性新增与覆盖，绝不隐式删除未纳管本地项，并将所有不在中央仓库中的非内置项汇总至 `untracked[]`。
4. **人类审批后显式清理（`prune`）**：将 `sync` 返回的 `untracked[]` 或 `agentweave prune --all --json` 预览清单清晰汇报给用户（说明将删除的目标、原因与路径），待用户明确批准后再执行 `agentweave prune --all --apply --yes --json`（或按 `--target` / `--kind` / `--resource` 精确清理）。

### 从远程仓库安装（一句话需求默认路由）

当用户直接发来一个 GitHub 仓库或链接并要求「安装里面的 Skill / MCP / 插件」时，按以下决策链处理：

1. **自动探测本机模式**：检查本机是否已安装 `agentweave` CLI 且中央仓库（`~/AgentWeave/store/` 或 `$AGENTWEAVE_HOME/store/`）已存在。
   - **已启用中央仓库**：默认一律**先入中央仓库，再 `sync` 分发**，避免游离在 `store/` 外导致后续被 `prune` 标为 `untracked`。
   - **未启用中央仓库**：走无状态直装（标准构建包走 `npx @agentweave/install`，纯 Skill 仓可用 `npx skills` 或按需询问是否初始化中央仓库）。
2. **作用范围与平台限定持久化**：
   - 未声明范围时默认安装为**本机全局配置**；仅当用户明确要求“只装当前项目”时才写入业务仓库的项目目录。
   - 用户限定目标平台（如“只给 Codex 装”或“不要装到 Pi”）时，默认先入库，再用 `agentweave policy only` / `policy exclude` **持久化写入 `store/sync-policy.json`** 后执行 `sync --all`，并在结果中告知已记入策略（后续想全平台同步可清空策略）；仅当用户明确要求“仅这次试装、不改长期策略”时才只执行单次 `sync <AGENT> --resource ...`。
3. **两段式仓库发现（CLI 标准检测 + Agent 非标准兜底）**：
   - **第一段（确定性优先）**：一律先跑 `agentweave github preview <URL|owner/repo> --json`（稀疏部分克隆、分层探测 Release / 标准插件 / `SKILL.md` / 根级 MCP 与规则）。单插件或用户已点名具体项直接进入 `github add`；仓库含多个未点名项时先列清单请用户挑选。
   - **第二段（非标准仓兜底）**：若 `github preview` 扫出 0 项或漏掉用户点名的非标准内容（如 README 里的 MCP 片段、散落提示词目录），由 AI 浅克隆（`git clone --depth 1`）至临时目录检索并按标准协议整理写入 `~/AgentWeave/store/`，完成后清理临时目录并执行 `sync`（同时告知用户该项未绑定 `github sync` 自动升级）。
4. **风险分级审批**：
   - **低风险闭环**：纯静态 Skill 且无同名冲突时，用户已明确授权安装，直接入库并 `sync` 后一次性汇报目标平台与路径。
   - **必须暂停确认**：遇到 ① 中央仓库同名冲突（需 `--replace` 覆盖）、② 含可执行 MCP 命令/远程 URL、`hooks.json` 或需填写密钥环境变量（严禁编造凭据）、③ 同步后涉及 `prune` 删除原有本地文件或共享副本时，必须先暂停展示明细，获用户确认后再执行。
5. **与独立安装器混用防打架**：在已启用中央仓库的机器上，若用户明确点名使用 `npx @agentweave/install` 或 `npx skills`，先简要提醒直装会游离在 `store/` 外、后续 `prune` 会标为未纳管，建议改走 `agentweave github add` + `sync`（或直装后顺手 `inspect` → `import` 收编入库）；若用户坚持直装则尊重指令直接执行。

---

## 核心原则（Agent 调用必读）

1. **仅管全局，不管项目级**：所有命令均操作本机用户级全局配置（`~/.codex`、`~/.claude`、`~/.cursor`、`~/.gemini`、`~/.pi/agent`、`~/.agents/skills` 等），不会修改业务代码仓库。
2. **中立中央仓库（SSOT）**：默认位于 `~/AgentWeave/store/`（可通过 `--root PATH` 或 `AGENTWEAVE_HOME` 覆盖）：
   - 全局规则：`store/AGENTS.md`（纯 Markdown 正文，不含注释标记）
   - Skills：`store/skills/<id>/SKILL.md`
   - MCP：`store/mcp.json`（中立标准 JSON 格式，支持 `stdio`、`streamable-http`、`sse`）
   - 插件：`store/plugins/<id>/`（导入常规内置平台插件时自动无感归一化为标准协议，并将平台专有 MCP 字段保入 `options.<targetId>`；语法合法前提下忽略无意义的 JSON 缩进/键序与换行差异）
   - 差异分发策略：`store/sync-policy.json`（可选，`version: 1`，记录平台黑名单 `targets.<agent>.exclude` 与资源限定平台 `resources.<kind:id>.only`）
   - 外部平台适配器：`adapters/<id>/`（支持纯 TS 与预编译 `.js`/`.mjs` npm 包）
3. **非交互调用优先 `--json`**：读取、盘点、预览与执行类命令统一加 `--json`，便于准确提取 `items`、`untracked`、`changes`、`skillConflicts`、`issues`、`revision` 等字段；传入 `--json` 时，所有参数错误、确认拒绝与异常均统一输出结构化 `{ ok: false, error: { code, message, hint? } }` 并返回非零退出码。耗时命令在交互终端自动输出实时步骤进度，非 TTY 自动降级为逐行日志，传 `--json` 时全程静默以保证纯 JSON 输出。
4. **先预览，再写入**：`sync`、`prune`、`plugin cleanup`、`rules sync`、`rules clean`、`distribute`、`github sync`、`save --overwrite`、`remove`、`source save` 默认安全预览或要求确认；AI Agent 非交互执行时先预览，确认后再显式传 `--apply --yes` 或 `--yes`。
5. **真实复制与轻量账本**：跨平台分发全程采用真实文件复制（按内容与执行权限跳过未变文件，不使用符号链接）；分发账本（`~/.agentweave/distribution/<target>.json`）仅保留轻量归属元数据，已移除旧版 `backup` 备份恢复机制（历史膨胀账本在读写时自动瘦身）。
6. **内置保护边界**：`inspect`、`sync`、`prune` 均严格保护平台内置项（`managedBy: 'builtin'`，含 Codex Windows `\\?\` 内置与 `BUILTIN_MCP_RULES`）、Claude 账号同步项（`managedBy: 'account'`）及 `unverified-bundle`。规则检查显示「入口未核验」时，先检查插件链接，禁止作为卸载残留清理。
7. **平台标识与资源键**：
   - 官方内置 5 平台：`codex`、`claude`、`cursor`、`antigravity`、`pi`（统一注册于仓库 `adapters/`）
   - 外部平台（如 `opencode`）：通过 `agentweave adapter add` 接入后自动纳入，实际列表以 `agentweave targets --json` 为准
   - 资源类型 `KIND`：`plugin` | `skill` | `mcp` | `instructions`
   - 资源键 `KIND:ID`：如 `skill:code-review`、`mcp:docs`、`plugin:review-kit`、`instructions:agents`；插件子组件为 `plugin:<PLUGIN_ID>/<KIND>:<COMPONENT_ID>`

---

## 命令完整手册

### 1. 只读盘点、状态与元信息（`inspect` / `status` / `targets`）

```sh
agentweave inspect [AGENT ...] [--target AGENT ...] [--kind KIND ...] [--all] [--raw] [--json]
# 纯只读盘点本机各平台资源、physicalPath（含 isSymlink / symlinkTarget / policyExcluded / policyExcludedTargets）与中央仓库对比状态；
# 默认严格过滤 builtin 与 Claude account 项（filtered 统计被过滤数量），JSON 模式下默认省略 instructions 原文（传 --raw 包含原文）；传 --all 显示全部。
# JSON 返回：{ workspacePath, targets, items, instructions, issues, warnings, filtered }

agentweave status [--raw] --json         # 查看中央仓库、跨平台同步状态与本机变化（默认精简资源文件体，传 --raw 包含完整 files）
agentweave targets --json                # 列出本机已检测到的 Agent 及支持的资源类型
agentweave targets <AGENT> --json        # 查看指定 Agent 的 MCP 传输方式、共享技能池与全局规则路径
agentweave capabilities --json           # 查看 CLI 版本、API 版本与能力清单
agentweave check-update --json           # 检查 @agentweave/cli 版本更新
```

### 2. 确定性单向同步（`sync`）与平台关注配置（`profile`）

- **单向新增与覆盖**：对中央仓库中存在的 `plugin`、`skill`、`mcp`、`instructions`，目标缺失则 `add`，内容或版本不同则直接 `overwrite`（即使该插件曾被外部修改或由 `@agentweave/install` 独立安装，也不再阻断覆盖）。仅保护 `builtin`、`account`、`unverified-bundle`、已停用插件以及 `BUILTIN_MCP_RULES` / 无法解析的原生 MCP。
- **不隐式删除，返回 `untracked`**：`sync` 绝不隐式删除不存在于中央仓库或被分发策略排除的本地插件、MCP、全局规则或散装 Skill；所有未纳管与被排除项汇总在 `SyncPlan.untracked[]`（`reason: 'not-in-store' | 'excluded' | 'plugin-shadowed-skill' | 'orphaned-rule-block'`），交由人类决定导入或运行 `prune`。
- **差异分发策略（`policy`）与共享池自动分流**：默认全量分发；可通过 `agentweave policy exclude` 给平台配置黑名单（支持整类或 `KIND:ID`），或用 `agentweave policy only` 限定某项资源只发给指定平台（`exclude` 优先于 `only`）。当某个独立 Skill 被任意共享技能池平台（Codex / Cursor / Pi）排除时，`sync` 会自动将其退出 `~/.agents/skills/` 共享池并写入其余允许平台的私有技能目录（如 `~/.codex/skills/`、`~/.cursor/skills/`、`~/.pi/agent/skills/`），共享池旧副本标为 `excluded` 交由 `prune` 清理。
- **真实复制与 Windows 容错**：写入与卸载共用用户级锁；Windows 下若宿主持有插件子目录句柄导致整目录替换报 `EPERM`/`EBUSY`，自动回退为可回滚的原地增量文件同步（Pi 升级遇旧摘要目录占用时保留新版本并将旧目录延后清理），无需关闭 Agent；同步后顺手静默清理已核实的旧目录与空目录残留，也可用 `agentweave plugin cleanup` 手动预览清理。
- **插件与散装通道**：支持插件的平台按原生/部分插件安装（自动编译跨平台 `rules/`、`agents/` 与标准 `hooks.json`；Codex / Claude Code / Pi 等无原生插件规则的平台默认把混合插件的 `rules/` 降级写入 `<!-- agentweave:<pluginId>:start/end -->` 全局规则块）；无插件概念的平台（如 OpenCode）自动拆包写入全局目录。预览同步时若发现插件 Skill 与本机散装 Skill 同名，`skillConflicts` 会列出路径与差异并默认保留两份，也可配合 `prune` 或 `--clean-duplicates` 处理私有副本。

```sh
# 平台关注类型配置（决定 status / 启动检查纳入哪些资源类型）
agentweave profile --json                        # 查看所有平台已保存的关注类型
agentweave profile <AGENT> <KIND ...> --json     # 设置指定平台关注的资源类型
agentweave profile <AGENT> --json                # 清除指定平台的关注类型配置

# 差异分发策略（写入 store/sync-policy.json：默认全量 + 平台黑名单 exclude + 资源限定 only）
agentweave policy --json                                       # 查看当前差异分发策略
agentweave policy exclude <AGENT> <KIND|KIND:ID ...> --json    # 添加平台黑名单项
agentweave policy exclude <AGENT> --remove <KIND|KIND:ID ...> --json  # 移除黑名单项
agentweave policy exclude <AGENT> --clear --json               # 清空指定平台黑名单
agentweave policy only <KIND:ID> <AGENT ...> --json            # 限定资源仅发往指定平台
agentweave policy only <KIND:ID> --clear --json                # 取消资源的平台限定

# 单平台预览 / 确定性同步（省略 KIND 时同步该平台支持的全部类型）
agentweave sync <AGENT> [KIND ...] --json
agentweave sync <AGENT> [KIND ...] --apply --yes --json

# 仅同步指定资源或插件子组件（不影响该平台上其他未选中资源）
agentweave sync <AGENT> --resource <KIND:ID> --apply --yes --json
agentweave sync <AGENT> skill --resource plugin:<PLUGIN_ID>/skill:<SKILL_ID> --apply --yes --json

# 多平台 / 全平台批量分发
agentweave sync --all [KIND ...] --json
agentweave sync --all --target codex --target cursor --apply --yes --json

# 高级冲突与清理选项（按需传入）
#   --prefer-component plugin:<P>/skill:<S>          (单平台：同批多插件拆包同名组件冲突时选择提供方)
#   --prefer-component-on <AGENT>=<KEY>              (多平台)
#   --clean-shared / --clean-shared-on <AGENT>       (允许清理其他平台仍在引用的共享技能)
#   --clean-duplicates / --clean-duplicates-on <AGENT>  (清理目标私有目录与共享池/插件自带 Skill 同名的重复散装副本)

# 预览或清理已核实的旧插件、临时目录与遗留空目录残留
agentweave plugin cleanup [--target <AGENT,...>] [--plugin <NAME,...>] [--dry-run] --json
agentweave plugin cleanup [--target <AGENT,...>] [--plugin <NAME,...>] --apply --yes --json
```

### 3. 显式冗余清理（`prune`）

用于清理不在中央仓库中或被 `store/sync-policy.json` 排除的非内置、非账号冗余项：

- **覆盖范围**：
  1. 多余或被策略排除的插件（原生 CLI 卸载及 Codex 受管 `.toml` 子智能体、Cursor / Antigravity 目录插件、Pi 本地包）；
  2. 多余或被策略排除的 MCP（不在 `store/mcp.json` 且非插件拆包持有、非 `BUILTIN_MCP_RULES`、可正常解析）；
  3. 平台私有散装 Skill、被策略排除的 Skill 及被已安装插件同名遮蔽的重复散装副本（遇软链接/目录联接仅 `unlink`，绝不删除指向目标；按策略自动分流到私有目录的受允许 Skill 保持受保护）；
  4. **共享技能池（`~/.agents/skills/`）**：单目标清理默认保守跳过（记入 `skipped`，`reason: 'shared-in-use'`），显式传 `--clean-shared` 才清理；传入 `--all` 或选定目标已覆盖全部已检测共享池消费平台时，自动进入统一共享池清理模式（`unifiedSharedPool: true`），同时清理已按策略退出共享池的 `excluded` Skill；
  5. 全局规则文件中 `status === 'orphaned'` 的残留 `<!-- agentweave:<plugin>:start/end -->` 区块，以及被策略排除时的个人受管块 `<!-- agentweave:start/end -->`（不碰第三方块，文件清空时删除空文件）。
- **安全约束**：默认只读预览（`dryRun: true`）；必须显式传 `--apply` 并经交互确认或 `--yes` 才执行删除（带 `revision` 校验与用户级锁）。

```sh
agentweave prune [AGENT ...] [--all] [--target AGENT ...] [--kind KIND ...] [--resource KIND:ID ...] [--clean-shared] [--dry-run] [--json]
# 预览待清理的冗余项（默认 dry-run，不修改磁盘）
# JSON 返回 PrunePlan：{ dryRun: true, targets, unifiedSharedPool, items, skipped, warnings, revision }

agentweave prune [AGENT ...] [--all] [--target AGENT ...] [--kind KIND ...] [--resource KIND:ID ...] [--clean-shared] --apply --yes --json
# 经用户确认后执行清理
# JSON 返回 PruneResult：{ dryRun: false, targets, unifiedSharedPool, removed, failed, skipped, warnings }
```

### 4. 本机发现、原文件修复与导入（`init` / `scan` / `source` / `import`）

```sh
agentweave init [--skip] [--yes] [--json]
# 首次初始化并扫描导入（--skip 直接初始化空仓库）

agentweave scan [AGENT ...] [--kind KIND ...] [--all] [--json]
# 兼容扫描入口：展示 8 位短 ID、冲突原因与异常项；默认隐藏 status=same 与内置项；--all 查看全部

agentweave import <ID...> [--replace <ID> ...] --json
# ID 支持完整扫描 ID、唯一 ≥6 位前缀（如 8 位短 ID）、KIND:ID 或资源 ID；覆盖中央已有冲突项时使用 --replace <ID>
```

查看或就地修复扫描出的本机原文件（如格式损坏的 Skill / MCP 配置）：

```sh
agentweave source files <SCAN_ID> --json
agentweave source read <SCAN_ID> [--path <REL_PATH>] --json
agentweave source save <SCAN_ID> --file <LOCAL_FILE> [--path <REL_PATH>] --revision <REV> --yes --json
# source save 返回 updatedId 后即可 agentweave import <updatedId> --json
```

### 5. 中央仓库资源管理（`list` / `show` / `create` / `save` / `remove` / `distribute`）

```sh
agentweave list [KIND] --json                     # 列出全部或按 plugin/skill/mcp/instructions 过滤
agentweave show <KIND:ID> --json                  # 导出完整资源 JSON（含 revision，用于编辑后回存）
agentweave show <KIND:ID> [--file <REL_PATH>]     # 查看资源详情、插件子组件或指定文本文件内容

# 新建本地资源（--tag 可重复传入）
agentweave create skill <ID> --description "<DESC>" --file <BODY.md> [--tag <TAG> ...] --json
agentweave create mcp <ID> --command <PROG> [--arg <ARG> ...] [--env KEY=VALUE ...] [--tag <TAG> ...] --json
agentweave create mcp <ID> --url <URL> [--transport streamable-http|sse] [--header KEY=VALUE ...] [--tag <TAG> ...] --json
agentweave create instructions <ID> --file <RULES.md> [--tag <TAG> ...] --json

# 从 JSON 保存或覆盖（覆盖需携带 show --json 的 revision 或 --revision REV）
agentweave save <RESOURCE.json> [--overwrite --yes] [--revision <REV>] --json

# 删除中央资源（仅删中央仓库副本；如需同步从各平台下线，请配合 agentweave prune --all --resource KIND:ID）
agentweave remove <KIND:ID> --yes --json

# 导入并分发本地 npm Bundle 目录
agentweave distribute --from <DIR> --target <AGENT> [--apply --yes] [--json]
```

### 6. 全局规则管理与平台规则检查（`rules`，别名 `instructions`）

- **个人规则受管块与首次原地包裹**：仅读写各平台规则文件中的 `<!-- agentweave:start --> ... <!-- agentweave:end -->` 区块，完整保留区块外第三方区块与插件规则块。当目标文件尚未包含个人受管块，且剥离插件规则块（及 `.mdc` frontmatter）后的正文与中央 `store/AGENTS.md` 规范化匹配时，首次同步会**原地包裹**既有个人正文，保留前后插件块与 `.mdc` 头，绝不追加重复副本。已安装但尚无规则文件的平台会自动创建目录与文件（Cursor 自动维护 `alwaysApply: true` 头）；未安装平台自动跳过。
- **平台规则检查与残留清理**：只读扫描各平台真实全局规则文件中的 `<!-- agentweave:<pluginName>:start/end -->` 区块并核对插件状态（「生效中」「插件已停用」「已卸载·残留」「入口未核验」）。`rules clean` 默认仅清理已卸载残留，也可通过 `--plugin <NAME>` 精准清理指定插件区块；文件清空时自动删除空文件。

```sh
agentweave rules show --json                                       # 查看中央 store/AGENTS.md 正文
agentweave rules set --text "<规则正文>" --json                     # 直接写入中央全局规则
agentweave rules set --file <RULES.md> --json                      # 从 Markdown 文件写入中央全局规则
agentweave rules import <AGENT> --json                             # 预览指定平台的全局规则（自动过滤插件块）
agentweave rules import <AGENT> --save --json                      # 导入并保存到中央仓库
agentweave rules sync [AGENT ...] [--target <AGENT> ...] --json    # 预览全局规则分发差异
agentweave rules sync [AGENT ...] [--target <AGENT> ...] --apply --yes --json  # 确认写入各已安装平台
agentweave rules inspect [AGENT ...] [--target <AGENT> ...] [--raw] --json     # 查看各平台真实全局规则与插件区块状态
agentweave rules clean [AGENT ...] [--target <AGENT> ...] [--plugin <NAME> ...] --json                # 预览清理差异
agentweave rules clean [AGENT ...] [--target <AGENT> ...] [--plugin <NAME> ...] --apply --yes --json  # 确认执行清理
```

### 7. 外部平台适配器与 GitHub 来源（`adapter` / `github`）

外部平台适配器支持纯 TS 文件/目录及预编译 `.js`/`.mjs` npm 包；npm 搜索自动区分 `[官方]`（`@agentweave/adapter-*`）与 `[社区]`（`agentweave-adapter-*`）。

```sh
agentweave adapter list --json                       # 列出已接入的外部平台适配器与加载诊断
agentweave adapter search [KEYWORD] --json           # 从 npm 搜索官方或社区平台适配器
agentweave adapter add <NPM_PKG|DIR|FILE.ts> --json  # 接入 npm 包或本地适配器（不执行 npm 生命周期脚本）
agentweave adapter remove <ID> --json                # 移除已接入的外部平台适配器
```

GitHub 来源支持 `owner/repo` 简写、分支/目录 URL 及 GitHub Releases 链接，裸仓库默认免限流试探 Release 直链 `agentweave-dist.tar.gz`，404 回退 Git 默认分支：

```sh
agentweave github list --json
agentweave github preview <URL|owner/repo> [--mode auto|git|release] [--release] [--ref <REF>] [--asset <FILE>] [--sub-path <DIR>] [--raw] [--all] --json
agentweave github add <URL|owner/repo> [ID ...] [--mode auto|git|release] [--release] [--ref <REF>] [--asset <FILE>] [--sub-path <DIR>] [--replace <ID> ...] [--revision <REV>] [--yes] --json
# ID 支持 8 位短前缀、KIND:ID 或资源 ID；无冲突时也可直接传 --yes 全选导入。
agentweave github check --json
agentweave github sync <SOURCE_ID> --json
agentweave github sync <SOURCE_ID> --yes [--replace-shared] --json
```

### 8. 插件构建、多仓聚合更新与 Release 打包（`build` / `update` / `pack`）

若源码仓 `agentweave.config.*` 配置了跨仓聚合 `imports`，应先执行 `agentweave build` 构建合包（或从已发布的 Release `agentweave-dist.tar.gz` 导入）。

```sh
agentweave build [DIR] [--out DIR] [--target AGENT ...] [--plugin-version VER] [--update] [--override SRC=PATH ...] [--marketplace|--no-marketplace] [--pack [--pack-out FILE]] --json
agentweave update [DIR] [SOURCE ...] [--source SRC ...] [--override SRC=PATH ...] --json
agentweave pack [BUILD_DIR] [--out FILE] --json
```

---

## 高频操作配方（Agent 工作流）

### 配方 1：全机盘点 → 整理入库 → 确定性同步 → 审批清理（标准流程）

```sh
# 1. 只读盘点本机各平台非内置资源与精确路径
agentweave inspect --json

# 2. 将需要保留的资源导入中央仓库（标准项直接 import，非标准项由 AI 读取 physicalPath 转换写入 ~/AgentWeave/store/）
agentweave import <ID> --json
agentweave rules import codex --save --json

# 3. 预览并确定性同步中央仓库到全部已检测平台，同时查看 untracked[]
agentweave sync --all --json
agentweave sync --all --apply --yes --json

# 4. 预览待清理冗余项并向用户展示，获批后执行清理
agentweave prune --all --json
agentweave prune --all --apply --yes --json
```

### 配方 2：彻底下线某个 Skill / MCP / 插件（删中央 + 显式 prune 各平台）

```sh
agentweave remove skill:old-skill --yes --json
agentweave prune --all --resource skill:old-skill --json
agentweave prune --all --resource skill:old-skill --apply --yes --json
```

### 配方 3：安全编辑中央仓库 MCP 配置并精准同步

```sh
agentweave show mcp:docs --json > /tmp/mcp-docs.json
# 修改 /tmp/mcp-docs.json（保留 revision 字段）
agentweave save /tmp/mcp-docs.json --overwrite --yes --json
agentweave sync --all mcp --resource mcp:docs --apply --yes --json
```

### 配方 4：检查并清理各平台遗留的插件规则区块

```sh
agentweave rules inspect --json
agentweave rules clean --json
agentweave rules clean --apply --yes --json
# 或用 prune 统一清理某类/全部冗余（含孤立规则区块）：
agentweave prune --all --kind instructions --apply --yes --json
```

### 配方 5：接入第三方平台（如 OpenCode）并设置关注同步类型

```sh
agentweave adapter add ./adapters/opencode.ts --json
agentweave targets --json
agentweave profile opencode skill mcp --json
agentweave sync opencode --json
agentweave sync opencode --apply --yes --json
```

### 配方 6：从 GitHub（自动 / 指定分支 / Releases）导入并分发（含按需平台限定）

```sh
# 1. 先预览仓库可识别的插件、Skill 或 MCP（支持 owner/repo、分支目录 URL、Release）
agentweave github preview owner/my-skills --json

# 2. 按可读 ID（KIND:ID / 8 位前缀）或无冲突 --yes 导入中央仓库
agentweave github add owner/my-skills skill:demo --revision <REV> --json

# 3. 若用户限定了目标平台，持久化写入分发策略（不限定则跳过此步）
agentweave policy only skill:demo codex --json

# 4. 确定性同步到各允许平台
agentweave sync --all --apply --yes --json
```

### 配方 7：预览并清理各平台已核实的旧插件或临时目录残留

```sh
agentweave plugin cleanup --json
agentweave plugin cleanup --apply --yes --json
agentweave plugin cleanup --target antigravity,pi --plugin my-plugin --apply --yes --json
```

### 配方 8：配置差异分发策略（黑名单排除 / 资源限定平台）并清理旧副本

```sh
# 给 Pi 排除 ponytail 插件，并限定某 Skill 仅分发给 Codex 与 Antigravity
agentweave policy exclude pi plugin:ponytail --json
agentweave policy only skill:codex-helper codex antigravity --json

# 先 sync（将受分流的 Skill 写入允许平台的私有目录，并把旧副本标为 excluded）
agentweave sync --all --apply --yes --json

# 再预览并经用户确认后 prune 清理旧副本（含退出共享池的旧共享 Skill）
agentweave prune --all --json
agentweave prune --all --apply --yes --json
```
