---
name: agentweave-cli
description: Manage local AI coding agent global configs across Codex, Claude Code, Cursor, Antigravity, Pi, and external adapters via `@agentweave/cli` (`agentweave`) and `~/AgentWeave/store/`. Trigger when inspecting configs/hooks/PATH (`inspect`), importing or normalizing into `store/`, installing from GitHub (`github preview`/`add`), setting distribution policies (`policy`), syncing Skills/MCP/plugins/rules (`sync`), auditing or cleaning rules (`rules inspect`/`clean`), translating third-party hooks, pruning redundancies (`prune`), cleaning plugin residuals (`plugin cleanup`), self-updating CLI (`self-update`), or configuring cross-device Git sync, daemon, autostart, and conflict resolution (`remote`).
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

1. **只读盘点（`inspect --json`）**：运行 `agentweave inspect --json` 获取各已检测平台上的非内置、非账号同步资源列表、精确磁盘路径 `physicalPath`、中央仓库对比状态（`new` / `conflict` / `same`）、全局规则快照、全局 Hooks 只读盘点、跨平台插件能力落差、GUI 桌面端 `PATH` 诊断与异常列表。该步骤纯只读，不修改任何配置文件。
2. **整理并写入中央仓库（`~/AgentWeave/store/`）**：
   - 标准可识别的插件、Skill、MCP 与全局规则：直接使用 `agentweave import`、`agentweave rules import --save` 或 `agentweave rules set` 入库。
   - 非标准第三方插件目录、自定义编辑、需要裁剪合并的配置或损坏文件：`~/AgentWeave/store/` 本身就是极简标准目录与 Markdown / JSON 文件，由 AI 直接读取 `inspect` 返回的 `physicalPath`，按标准协议格式（`store/AGENTS.md`、`store/skills/`、`store/mcp.json`、`store/plugins/`）整理并写入中央仓库。
3. **确定性单向同步（`sync`）**：先运行 `agentweave sync --all --json` 预览，确认后执行 `agentweave sync --all --apply --yes --json`。`sync` 对中央仓库中存在的资源一律执行确定性新增与覆盖（并自动将软链接形态的 Skill 目录规范化为真实目录副本，不触碰外部原目标），绝不隐式删除未纳管本地项，并将所有不在中央仓库中的非内置项汇总至 `untracked[]`。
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
4. **先预览，再写入**：`sync`、`prune`、`plugin cleanup`、`rules sync`、`rules clean`、`github sync`、`remove` 默认安全预览或要求确认；AI Agent 非交互执行时先预览，确认后再显式传 `--apply --yes` 或 `--yes`。
5. **真实复制、软链接规范化与轻量账本**：跨平台分发全程采用真实文件复制（按内容与执行权限跳过未变文件，不使用符号链接）；若目标 Skill 路径为历史软链接（如旧 `skillshare` 遗留），即使指向内容与中央仓库一致，`sync` 也会将其强制规范化为真实目录副本（仅 `unlink` 软链接本身，绝不删改外部原目标）。分发账本（`~/.agentweave/distribution/<target>.json`）仅保留轻量归属元数据，已移除旧版 `backup` 备份恢复机制（历史膨胀账本在读写时自动瘦身）。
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
# 同时只读发现全局 Hooks（Antigravity / Cursor / Codex / Claude Code）、汇报跨平台插件能力落差并体检 GUI 桌面端裸解释器 PATH 风险；
# 默认严格过滤 builtin 与 Claude account 项（filtered 统计被过滤数量），JSON 模式下默认省略 instructions 原文与 hooks[].rawContent（传 --raw 包含原文）；传 --all 显示全部。
# JSON 返回：{ workspacePath, targets, items, instructions, hooks, capabilityGaps, issues, warnings, filtered }
#   - hooks[]: { targetId, targetName, path, exists, format, events, commandCount, commands, lineCount?, rawContent?, error? }
#   - capabilityGaps[]: { pluginId, pluginName, allCapabilities, targets, summary }（同时汇总至 warnings[]）
#   - warnings[]: 含能力落差摘要与 GUI 桌面端裸解释器 PATH 体检提示（fnm/nvm/volta/asdf/mise/pyenv）

agentweave status [--raw] --json         # 查看中央仓库、跨平台同步状态与本机变化（默认精简资源文件体，传 --raw 包含完整 files）
agentweave targets --json                # 列出本机已检测到的 Agent 及支持的资源类型
agentweave targets <AGENT> --json        # 查看指定 Agent 的 MCP 传输方式、共享技能池与全局规则路径
agentweave capabilities --json           # 查看 CLI 版本、API 版本与能力清单
agentweave check-update --json           # 检查 @agentweave/cli 版本更新（优先 npm 注册表）
agentweave self-update [--apply --yes] [--dry-run] --json  # 识别包管理器原地升级 @agentweave/cli 并平滑重启开机守护
```

### 2. 确定性单向同步（`sync`）与差异分发策略（`policy`）

- **单向新增、覆盖与软链接规范化**：对中央仓库中存在的 `plugin`、`skill`、`mcp`、`instructions`，目标缺失则 `add`，内容或版本不同则直接 `overwrite`（即使该插件曾被外部修改或由 `@agentweave/install` 独立安装，也不再阻断覆盖）。若目标 Skill 目录（共享池 `~/.agents/skills/<id>` 或平台私有目录）是符号链接，即使内容哈希一致也会视为需要规范化并替换为真实目录副本（仅 `unlink` 软链接本身，绝不删改外部目标）。仅保护 `builtin`、`account`、`unverified-bundle`、已停用插件以及 `BUILTIN_MCP_RULES` / 无法解析的原生 MCP。
- **不隐式删除，返回 `untracked`**：`sync` 绝不隐式删除不存在于中央仓库或被分发策略排除的本地插件、MCP、全局规则或散装 Skill；所有未纳管与被排除项汇总在 `SyncPlan.untracked[]`（`reason: 'not-in-store' | 'excluded' | 'plugin-shadowed-skill' | 'orphaned-rule-block'`），交由人类决定导入或运行 `prune`。
- **差异分发策略（`policy`）与共享池自动分流**：默认全量分发；可通过 `agentweave policy exclude` 给平台配置黑名单（支持整类或 `KIND:ID`），或用 `agentweave policy only` 限定某项资源只发给指定平台（`exclude` 优先于 `only`）。当某个独立 Skill 被任意共享技能池平台（Codex / Cursor / Pi）排除时，`sync` 会自动将其退出 `~/.agents/skills/` 共享池并写入其余允许平台的私有技能目录（如 `~/.codex/skills/`、`~/.cursor/skills/`、`~/.pi/agent/skills/`），共享池旧副本标为 `excluded` 交由 `prune` 清理。
- **真实复制与 Windows 容错**：写入与卸载共用用户级锁；Windows 下若宿主持有插件子目录句柄导致整目录替换报 `EPERM`/`EBUSY`，自动回退为可回滚的原地增量文件同步（Pi 升级遇旧摘要目录占用时保留新版本并将旧目录延后清理），无需关闭 Agent；同步后顺手静默清理已核实的旧目录与空目录残留，也可用 `agentweave plugin cleanup` 手动预览清理。
- **插件与散装通道**：支持插件的平台按原生/部分插件安装（自动编译跨平台 `rules/`、`agents/` 与标准 `hooks.json`；Codex / Claude Code / Pi 等无原生插件规则的平台默认把混合插件的 `rules/` 降级写入 `<!-- agentweave:<pluginId>:start/end -->` 全局规则块）；无插件概念的平台（如 OpenCode）自动拆包写入全局目录。预览同步时若发现插件 Skill 与本机散装 Skill 同名，`skillConflicts` 会列出路径与差异并默认保留两份，也可配合 `prune` 或 `--clean-duplicates` 处理私有副本。

```sh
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

### 4. 本机初始化与导入（`init` / `import`）

```sh
agentweave init [--skip] [--yes] [--json]
# 首次初始化并扫描导入（--skip 直接初始化空仓库）

agentweave import <ID...> [--replace <ID> ...] --json
# ID 支持 inspect 返回的完整 ID、唯一 ≥6 位前缀、KIND:ID 或资源 ID；覆盖中央已有冲突项时使用 --replace <ID>
```

> 若 `inspect --json` 报告原文件损坏或属于非标准第三方配置，直接用原生文件工具读取并编辑 `physicalPath`（或按标准协议写入 `~/AgentWeave/store/`）即可，无需额外中间命令。

### 5. 中央仓库资源管理（`list` / `show` / `remove`）

`~/AgentWeave/store/` 本身由纯 Markdown、JSON 与标准目录构成（`store/AGENTS.md`、`store/skills/<id>/SKILL.md`、`store/mcp.json`、`store/plugins/<id>/`）。新增或编辑资源时，除使用 `import`、`rules set`、`github add` 外，AI Agent 可直接读写 `store/` 下的标准文件，再用 `sync` 预览并分发。

```sh
agentweave list [KIND] --json                     # 列出全部或按 plugin/skill/mcp/instructions 过滤
agentweave show <KIND:ID> --json                  # 查看完整资源结构 JSON
agentweave show <KIND:ID> [--file <REL_PATH>]     # 查看资源详情、插件子组件或指定文本文件内容

# 删除中央资源（仅删中央仓库副本；如需同步从各平台下线，请配合 agentweave prune --all --resource KIND:ID）
agentweave remove <KIND:ID> --yes --json
```

### 6. 全局规则管理与全平台常驻规则全景盘点（`rules`，别名 `instructions`）

- **个人规则受管块与首次原地包裹**：仅读写各平台规则文件中的 `<!-- agentweave:start --> ... <!-- agentweave:end -->` 区块，完整保留区块外第三方区块与插件规则块。当目标文件尚未包含个人受管块，且剥离插件规则块（及 `.mdc` frontmatter）后的正文与中央 `store/AGENTS.md` 规范化匹配时，首次同步会**原地包裹**既有个人正文，保留前后插件块与 `.mdc` 头，绝不追加重复副本。已安装但尚无规则文件的平台会自动创建目录与文件（Cursor 自动维护 `alwaysApply: true` 头）；未安装平台自动跳过。
- **全平台常驻规则全景盘点与残留清理**：`rules inspect` 只读扫描各平台受管全局规则文件（`files[]`）及 `<!-- agentweave:<pluginName>:start/end -->` 区块状态（「生效中」「插件已停用」「已卸载·残留」「入口未核验」），并同时盘点非受管常驻规则文件（`extraRuleFiles[]`，如 Cursor 下其他 `alwaysApply: true` 或无 `globs` 限制的 `.mdc` / `.md`，以及未含受管块或插件块的 `AGENTS.override.md`——不与 `files[]` 重复计数）与已安装插件自带的独立规则文件（`pluginRuleFiles[]`，如 Antigravity `plugins/*/rules/*.md`、Cursor `plugins/local/*/rules/*.mdc`，标注 `status: 'installed' | 'disabled' | 'unverified'` 与 `alwaysApply` / `trigger` / `globs`），三类条目均附带 `lineCount` 与 `byteLength` 体量估算（默认省略原文，传 `--raw` 返回完整内容）。`rules clean` 默认仅清理已卸载残留，也可通过 `--plugin <NAME>` 精准清理指定插件区块；文件清空时自动删除空文件。

```sh
agentweave rules show --json                                       # 查看中央 store/AGENTS.md 正文
agentweave rules set --text "<规则正文>" --json                     # 直接写入中央全局规则
agentweave rules set --file <RULES.md> --json                      # 从 Markdown 文件写入中央全局规则
agentweave rules import <AGENT> --json                             # 预览指定平台的全局规则（自动过滤插件块）
agentweave rules import <AGENT> --save --json                      # 导入并保存到中央仓库
agentweave rules sync [AGENT ...] [--target <AGENT> ...] --json    # 预览全局规则分发差异
agentweave rules sync [AGENT ...] [--target <AGENT> ...] --apply --yes --json  # 确认写入各已安装平台
agentweave rules inspect [AGENT ...] [--target <AGENT> ...] [--raw] --json     # 全景盘点各平台常驻规则；JSON 返回 { files, extraRuleFiles, pluginRuleFiles }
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

### 9. 可选跨设备 Git 同步与轻量守护进程（`remote`）

默认关闭、按需启用；一次仅绑定一个用户自有 Git 仓库（公有或私有自选；已绑定时仅预览同仓库返回 `mode: 'already-linked'`，传入不同仓库、无参调用或追加 `--apply` 均报错并提示先 `disconnect`），同步 `~/AgentWeave/store/`（`.git` 位于 `~/AgentWeave/` 根目录，白名单 `.gitignore` 严格隔离本机 `agentweave-settings.json`、`adapters/` 与锁文件）：

- **首次接入与新机并集（`remote init`）**：显式传 `<URL>` 时默认只读预览（已绑定状态下预览同仓库返回 `mode: 'already-linked'`，传入不同仓库、无参调用或加 `--apply` 则报错并要求先运行 `agentweave remote disconnect`）；交互终端无参运行 `agentweave remote init` 进入引导向导（支持 `owner/repo` 简写与 HTTPS/SSH 协议选择、空 `store/` 但本机已有非内置配置时的并集防呆提醒、收尾顺手开启开机自启）。当本机与远端均已有资源时自动对非冲突项取并集，冲突项通过 `--resolve KIND:ID=local|remote`（`store/sync-policy.json` 策略冲突键为 `policy:sync-policy`）或 `--conflict local|remote` 显式裁决后再合入并推送；后续冲突解决（`remote resolve`）自动基于 `git merge-base` 做三路合并，避免复活远端已删除资源。
- **配置持久化管理（`remote config`）**：随时查看或修改轮询间隔（`--interval`，严格校验 `15 ~ 86400` 秒整数）、自动推送（`--auto-push`/`--no-auto-push`）、自动分发（`--auto-sync`/`--no-sync`）、同步删旧（`--sync-deletes`/`--no-sync-deletes`）、桌面通知（`--notify`/`--no-notify`）与私有仓密钥放行（`--allow-secrets`/`--no-allow-secrets`）；修改 `--interval` 时若已开启开机自启则同步刷新自启配置。
- **密钥守门与跨系统 MCP 保险分发**：推送前自动扫描 `store/mcp.json`、插件内 `mcp.json` 及文本文件中的疑似明文密钥，默认阻断并提示改用 `${ENV_VAR}`（确认安全后可传 `--allow-secrets`），同时温和提示含单系统绝对路径的 MCP；拉取或 `sync` 分发时，**只分发当前系统可安全处理的项**——遇到含异系统绝对路径（如 Windows 遇到 `/opt/homebrew/...` 或 `/Users/...`，macOS/Linux 遇到 `C:\...`）的 `stdio` MCP 会安全跳过不写入，并将告警持久化至 `runtime.lastWarnings`（可通过 `agentweave remote status --json` 查看）交由用户/AI 适配。
- **稳态同步、策略删旧与正交边界**：`sync` 保持纯本机分发不碰网络；CLI 写入 `store/` 后按 `autoPush` 自动推送，若 AI 直接编辑 `store/` 文件，开启后台守护进程时会在安静满 **1 分钟防抖** 后自动推送（未开守护进程时按需手动补跑 `agentweave remote push --json`）。拉取新提交时，自动精准清理远端已删除资源及本次 `sync-policy.json` 变更中新变成 `excluded` 的旧副本（绝不误删本机其他未纳管项），再自动分发；遇到合并冲突时立刻中止 rebase 保持 `store/` 完整并发送桌面提醒。
- **退出码与 JSON 契约提示**：`remote pull|push|sync --json` 遇到冲突（`conflict`）、密钥拦截（`blocked-secrets`）或同步受阻（`error`）时，返回退出码 `1`，但 `stdout` 仍输出带 `conflicts` / `secretWarnings` 明细的业务结构化 JSON（便于 AI 直接读取并进入解决流程）。
- **可选守护、自适应轮询、锁屏/休眠暂停与开机自启**：`remote watch` 采用 30 秒纯本地心跳驱动轻量 `git ls-remote` 自适应轮询（以 `--interval` 默认 60 秒为活跃基线，连续 10 分钟无变更放缓至 5 分钟、40 分钟无变更封顶 15 分钟；发生同步、本地改动、休眠唤醒或锁屏解锁立刻恢复活跃档），**锁屏与休眠期间自动停止联网**，解锁或唤醒瞬间立即拉取同步；`autoPush: false` 时严格只拉不推；监听 `store/` 本地变动带 1 分钟防抖防碎提交；遇到推送被拒/鉴权失败/冲突/密钥拦截等不可自愈错误时弹 1 次桌面提醒并停止空转重试，遇到临时网络异常按 **5 分钟 → 25 分钟 → 1 小时** 阶梯重试 3 次，仍失败后提醒 1 次并暂停空转，直到电脑休眠唤醒、锁屏解锁、重启或本地有新改动时自动恢复。`remote autostart enable|disable|status` 按需注册/移除开机自启（macOS `launchd` 与 Linux `systemd` 自动快照当前终端 `PATH` + 常见目录兜底，确保后台能找到 `git`/`gh`/`codex`/`claude`）。

```sh
agentweave remote init [URL] [--branch NAME] [--conflict local|remote] [--resolve KIND:ID=local|remote] [--interval SEC] [--no-auto-push] [--no-sync] [--no-sync-deletes] [--no-notify] [--allow-secrets] [--autostart] [--apply --yes] --json
agentweave remote status --json
agentweave remote config [--interval SEC] [--auto-push|--no-auto-push] [--auto-sync|--no-sync] [--sync-deletes|--no-sync-deletes] [--notify|--no-notify] [--allow-secrets|--no-allow-secrets] --json
agentweave remote push|pull|sync [--no-sync] [--no-sync-deletes] [--allow-secrets] --json
agentweave remote resolve [--conflict local|remote] [--resolve KIND:ID=local|remote] [--no-sync] [--allow-secrets] [--apply --yes] --json
agentweave remote watch [--interval SEC] [--once] [--no-watch-fs] --json
agentweave remote autostart [enable|disable|status] [--interval SEC] [--dry-run] --json
agentweave remote disconnect --yes --json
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
agentweave show mcp:docs --json
# 直接编辑 ~/AgentWeave/store/mcp.json 中的 docs 条目
agentweave sync --all mcp --resource mcp:docs --json
agentweave sync --all mcp --resource mcp:docs --apply --yes --json
# 若已启用跨设备同步且未运行后台守护进程（remote watch），直改 store/ 文件后按需手动推送一次：
agentweave remote push --json
```

### 配方 4：检查并清理各平台遗留的插件规则区块

```sh
agentweave rules inspect --json
agentweave rules clean --json
agentweave rules clean --apply --yes --json
# 或用 prune 统一清理某类/全部冗余（含孤立规则区块）：
agentweave prune --all --kind instructions --apply --yes --json
```

### 配方 5：接入第三方平台（如 OpenCode）并按策略同步

```sh
agentweave adapter add ./adapters/opencode.ts --json
agentweave targets --json
# 如需屏蔽该平台不关心的整类或单项资源，通过 policy exclude 持久化配置：
agentweave policy exclude opencode plugin --json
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

### 配方 9：第三方 Hook 跨平台调研与转化配方

`@agentweave/cli` 对用户级全局 Hooks 坚持 **「只读盘点 + Skill 引导 Agent 桥接」** 边界，不引入 `store/hooks/` 强托管，也不在 CLI 代码内硬编码脆弱的第三方脚本逆向转换。当某工具在 Claude Code / Codex / Cursor 等平台有全局 Hook，而其他平台缺失时，按下方协议速查表与五步法完成安全桥接。

#### 各平台全局 Hook I/O 协议速查表

| 平台                    | 配置文件                                                                                                         | 关键事件与结构                                                                                                                                                                                       | stdout 注入上下文契约与防踩坑要点                                                                                                                                                                                                                                                                                                                                                                                                               |
| :---------------------- | :--------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude Code / Codex** | `~/.claude/settings.json`（`hooks` 对象）<br>`~/.codex/config.toml`（`[[hooks.*]]`，兼容 `~/.codex/hooks.json`） | `SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`SubagentStart`、`Stop`                                                                                                             | `{ "hookSpecificOutput": { "hookEventName": "...", "additionalContext": "..." } }`                                                                                                                                                                                                                                                                                                                                                              |
| **Cursor**              | `~/.cursor/hooks.json`                                                                                           | `sessionStart`、`beforeSubmitPrompt`、`preToolUse`、`postToolUse`、`stop`                                                                                                                            | `sessionStart` 输出 `{ "additional_context": "..." }`；事件名采用小驼峰                                                                                                                                                                                                                                                                                                                                                                         |
| **Antigravity**         | `~/.gemini/config/hooks.json`                                                                                    | **外层必须按分组名包裹** `{ "<groupName>": { ... } }`；组内支持 `SessionStart`（扁平处理器列表）、`PreInvocation`（扁平处理器列表）、`PreToolUse` / `PostToolUse`（带 `matcher` 的分组列表）、`Stop` | **严格 protojson**：`{ "injectSteps": [{ "systemMessage": { "systemMessage": "..." } }] }`。<br>⚠️ **四大红线**：① 必须用外层 `<groupName>` 对象包裹，严禁把 `SessionStart` / `PreInvocation` 直接放在 JSON 顶层；② 未知顶层键（如 `additionalContext`）会静默 fail-open 且**不注入任何内容**；③ `PreInvocation` **必须按 `invocationNum === 0` 防抖**，避免每轮重复注入；④ `PreToolUse` / `PostToolUse` 仅支持门禁或改写，**不支持上下文注入** |

Antigravity `~/.gemini/config/hooks.json` 最小合法骨架（外层 `<groupName>` 不可省略）：

```json
{
  "<groupName>": {
    "enabled": true,
    "SessionStart": [
      {
        "type": "command",
        "command": "/opt/homebrew/bin/node /abs/path/to/hook.mjs",
        "timeout": 10
      }
    ],
    "PreInvocation": [
      {
        "type": "command",
        "command": "/opt/homebrew/bin/node /abs/path/to/hook.mjs",
        "timeout": 5
      }
    ],
    "PreToolUse": [
      {
        "matcher": "run_command",
        "hooks": [
          {
            "type": "command",
            "command": "/usr/bin/python3 /abs/path/to/guard.py",
            "timeout": 15
          }
        ]
      }
    ]
  }
}
```

#### 五步转化工作流

1. **只读盘点现有 Hooks 与环境体检**：运行 `agentweave inspect --json`，查看 `hooks[]`（各平台全局 Hooks 路径、事件与命令）、`capabilityGaps[]`（跨平台插件能力落差，含 `hooks` / `pi-extension` / `rules` 等）以及 `warnings[]`（含 GUI 桌面端裸解释器 `PATH` 体检提示），明确哪些平台已有 Hook、哪些平台缺失。
2. **阅读上游 Hook 逻辑**：读取源平台配置指向的脚本源码或 CLI 子命令，理清触发事件、stdin JSON 结构、环境变量依赖以及预期输出的上下文或拦截条件。
3. **编写 fail-open 桥接脚本（固定解释器绝对路径）**：
   - 将桥接脚本放在稳定位置（如 `~/.agentweave/hooks/` 或目标平台配置目录下），保留可执行权限。
   - **全程 fail-open**：任何解析失败、上游命令超时或无需注入的场景，必须静默输出 `{}` 并以退出码 `0` 退出，绝不阻断宿主正常对话。
   - **Antigravity 专项适配**：若挂载到 `PreInvocation`，从 stdin JSON 校验 `invocationNum === 0`（非首次直接输出 `{}`）；需要注入提示词时严格输出 `{ "injectSteps": [{ "systemMessage": { "systemMessage": "..." } }] }`。
   - **固定稳定解释器绝对路径**：用 `which` / `command -v` 定位稳定绝对路径（如 `/opt/homebrew/bin/node`、`/usr/bin/python3` 或非易变符号链接），不要写裸 `node` / `npx` / `python3`，防止 Cursor / Antigravity 等 GUI 桌面端因未继承 `fnm` / `nvm` / `pyenv` 的 shell `PATH` 而静默失败。
4. **注册到目标平台 `hooks.json`**：先向用户展示将写入的配置片段（注意区分 Antigravity 的扁平列表事件与带 `matcher` 分组事件），获批后合并写入目标 `hooks.json`，保留已有其他 Hook 不覆盖。
5. **执行 stdin / stdout 冒烟验证**：在终端直接喂入模拟事件 JSON 测试脚本输出，确认正常分支返回严格符合目标平台契约的单行 JSON（无多余日志污染 stdout），异常、空输入或非首次 `invocationNum` 分支稳定回落 `{}` 且退出码为 `0`：

```sh
# 示例：验证 Antigravity 桥接脚本的首次触发与非首次防抖
printf '{"invocationNum":0}\n' | /opt/homebrew/bin/node ~/.agentweave/hooks/my-bridge.mjs
printf '{"invocationNum":1}\n' | /opt/homebrew/bin/node ~/.agentweave/hooks/my-bridge.mjs
```

### 配方 10：全平台常驻规则冲突与翻译审查配方

配合全景 `rules inspect`，帮助用户一次性看清所有平台真正会注入上下文的常驻规则（包含非受管 `.mdc`、覆盖文件与插件独立规则），识别隐性冲突与跨平台割裂：

1. **采集全平台常驻规则全景**：运行 `agentweave rules inspect --json`（需要阅读原文细节时加 `--raw`），收集 `{ files, extraRuleFiles, pluginRuleFiles }`——涵盖各平台的受管全局规则文件（`files[]`）、非受管常驻规则（`extraRuleFiles[]`，`kind: 'cursor-rule' | 'override'`，如 Cursor 目录下其他 `alwaysApply: true` 或无 `globs` 限制的 `.mdc` / `.md` 以及未含受管块的 `AGENTS.override.md`）与插件独立规则（`pluginRuleFiles[]`，如 Antigravity `plugins/*/rules/*.md`、Cursor `plugins/local/*/rules/*.mdc`，含 `status` / `alwaysApply` / `trigger` / `globs`），以及各文件的 `lineCount` / `byteLength` 体积估算。
2. **输出平台对比矩阵**：按平台汇总一张清晰对照表，列出「受管主文件与区块」「额外常驻规则文件」「插件独立规则文件」「总行数与体积」，让用户一眼识别上下文膨胀点。
3. **非中文规则翻译审阅**：对英文或其他非中文的常驻规则（尤其是第三方插件自带规则与历史遗留 `.mdc`），逐条翻译提炼为简洁直白的中文要点，注明触发方式（常驻 / glob / 插件随附）与核心指令，方便用户快速决策去留。
4. **标出冲突规则与跨平台不对称项**：
   - **语义 / 工具冲突**：重点排查相互矛盾的路由或行为约束（例如 Cursor 中额外常驻的 `context7.mdc` 与 `loci` 规则争夺文档查询优先级，或不同插件对同一工具链给出相反规范）。
   - **跨平台规则不对称**：高亮只在部分平台生效的插件规则（如 Cursor 有 `plugins/local/*/rules/*.mdc`、Antigravity 有 `plugins/*/rules/*.md`，而 Codex / Claude Code 仅降级为规则区块或完全缺失），给出「收敛进 `store/AGENTS.md`」「用 `rules clean` 清理孤立区块」或「按平台删减冲突文件」的明确建议，待用户确认后再执行修改。

```sh
# 1. 获取全平台常驻规则结构与体量统计
agentweave rules inspect --json

# 2. 需要审阅或翻译具体英文规则正文时拉取完整内容
agentweave rules inspect --raw --json
```

### 配方 11：跨设备 Git 同步引导（首次接入）与冲突解决配方

当用户希望在多台设备（如 Windows + macOS）间同步中央仓库，或收到桌面提醒/发现 `status` 报同步冲突时，按以下编排步骤引导处理（**严禁替用户擅自开启开机自启、擅自放行明文密钥或擅自裁决冲突**）：

#### 一、首次同步仓库引导流程

1. **发现或创建仓库并预览**：
   - 若用户未给出具体仓库地址（如仅说「帮我开启跨设备同步」或「把我的同步仓库接上」），当本机已登录 `gh` CLI 时，先用 `gh repo list --topic agentweave-store --json nameWithOwner,url,isPrivate` 查找已有私有同步仓；若未找到，主动提议用 `gh repo create <owner>/agentweave-store --private --description "Personal AgentWeave central store for cross-device sync"` 创建私有仓库，并顺手打上 `agentweave-store`、`agentweave`、`ai-agents`、`dotfiles` 关键词标签（`gh repo edit <repo> --add-topic ...`），方便以后在新电脑上一句话自动发现。
   - 确认仓库地址（支持 HTTPS、SSH 或 GitHub 简写 `owner/repo`；公有/私有由用户自选，若用户准备用公有仓库须提醒切勿存入明文密钥）后，先跑只读预览：
     ```sh
     agentweave remote init <URL> --json
     ```
2. **按预览返回的 `mode` 分流引导**：
   - **`bootstrap-push`（首台设备，远端为空）**：确认用户本机想同步的配置已导入 `~/AgentWeave/store/`（若 `store/` 还是空的，先引导走「配方 1」导入），确认无 `secretWarnings` 后执行 `--apply --yes --json` 完成首次推送。
   - **`fresh-pull`（新机接入，本机 `store/` 为空）**：
     - **防呆检查**：重点查看预览 JSON 中的 `localExistingCount` 与 `localExistingKeys`！若 `localExistingCount > 0`，必须先暂停告知用户：「本机 Agent 目录里已有 N 项非内置配置（如 `skill:xxx`），但中央 `store/` 为空；直接拉取会用远端同名项覆盖且不会上传本机已有项」——询问用户是**先运行 `agentweave init`（或 `inspect` + `import`）导入后再并集合并**，还是**直接以远端为准覆盖**。
   - **`join-merge`（第二台已有 `store/` 的设备接入）**：向用户展示清晰汇总——`remoteOnly`（远端拉入）、`localOnly`（本机保留并回推，实现 `AB + BC → ABC` 并集）、`same`（语义一致）与 `conflicts`（需裁决项）。无冲突时直接经确认执行 `--apply --yes --json`；有冲突时转入下方「冲突解决流程」。
   - **`already-linked`（已绑定同一仓库）**：仅在已绑定状态下预览同仓库时返回；若要修改同步参数改用 `agentweave remote config`，若要更换不同仓库或重新 `--apply` 须先运行 `agentweave remote disconnect --yes`。
3. **密钥拦截处理（`secretWarnings` / `blocked-secrets`）**：
   - 若预览或推送检测到疑似明文密钥，先暂停并向用户展示脱敏后的位置与原因，**绝不默认静默传 `--allow-secrets`**。
   - **按仓库可见性给出清晰选择**：
     - **公开仓库**：强烈建议将 `store/mcp.json`（或插件内 `mcp.json`）中的明文值改为 `${ENV_VAR}` 占位符，绝不建议放行；
     - **个人私有仓库**：平等提供两个选项由用户拍板——① 改为 `${ENV_VAR}` 占位符更安全；② 个人私有仓库追求跨机零配置省事，经用户明确授权后传 `--allow-secrets` 直接上传并持久化（第二台接入同一私有仓的设备在用户确认后也可用 `agentweave remote config --allow-secrets --json` 一次性持久化放行，避免后续自动推送反复拦截）。
4. **可选收尾（开机自启与后台轮询）**：
   - 绑定与首次分发完成后，主动询问用户：「是否顺便开启可选的系统原生开机自启与每 60 秒后台轮询守护（冲突时弹桌面提醒）？」获批后再执行：
     ```sh
     agentweave remote autostart enable --json
     ```

#### 二、仓库冲突解决流程（首次接入冲突 / 日常同步冲突）

遇到首次接入 `conflicts[]` 不为空，或日常拉取/桌面通知提示冲突（`remote status --json` 显示 `runtime.state === 'conflict'`；此时 `store/` 已自动 `rebase --abort` 保持干净，无 `<<<<<<<` 破坏标记）时：

1. **采集冲突明细**：
   - 首次接入冲突：使用 `agentweave remote init <URL> --json` 返回的 `conflicts[]`。
   - 日常同步冲突：运行 `agentweave remote resolve --json` 获取基于 `git merge-base` 计算的三路冲突列表 `conflicts[]`（含内容双向修改冲突，以及「一方修改、另一方已删除」的删改冲突）。
2. **向用户展示清晰对比（按需读具体 diff）**：
   - 逐项列出 `key`（资源为 `KIND:ID`，`store/sync-policy.json` 策略冲突为 `policy:sync-policy`）、`localSummary` 与 `remoteSummary`；若用户需要判断具体改了哪几行，AI 可直接读取本地 `~/AgentWeave/store/...` 与 `git -C ~/AgentWeave show origin/<branch>:store/...` 提炼中文差异要点后交由用户拍板。
3. **按用户明确选择执行合并与推送**：
   - 逐项指定不同保留方时使用多个 `--resolve KIND:ID=local|remote`（`sync-policy.json` 冲突传 `--resolve policy:sync-policy=local|remote`）；全部保留同一侧时使用 `--conflict local|remote`：

     ```sh
     # 首次接入冲突裁决示例
     agentweave remote init <URL> --resolve skill:shared=local --resolve instructions:agents=remote --apply --yes --json

     # 日常同步冲突裁决示例（三路合并不会复活远端已删的未修改资源）
     agentweave remote resolve --resolve instructions:agents=local --apply --yes --json
     # 或全部以远端/本机为准：
     agentweave remote resolve --conflict remote --apply --yes --json
     ```

4. **收口核验**：运行 `agentweave remote status --json`，确认 `runtime.state === 'idle'`，向用户汇报合并后的提交短哈希与自动分发的目标平台。

#### 三、新机落地四项扫尾检查（Git 刻意不同步的本机资产）

跨设备同步仅同步可移植的 `~/AgentWeave/store/`，新电脑完成首次 `remote init` 拉取与分发后，AI 应主动执行以下 4 项快速体检并向用户汇报缺口：

1. **环境变量补齐**：扫描 `~/AgentWeave/store/mcp.json`（及插件 `mcp.json`）中的 `${ENV_VAR}` 占位符，对照本机环境列出尚未配置的变量名，提示用户写入系统环境或 shell profile（严禁编造密钥）。
2. **异系统 MCP 路径适配**：检查 `remote init` / `remote pull` 返回的 `distributed.warnings`，以及 `agentweave remote status --json` 中持久化的 `runtime.lastWarnings`；若有因异系统绝对路径被安全跳过的 `stdio` MCP（如 Mac 的 `/opt/homebrew/...` 同步到 Windows），帮用户在当前系统补装依赖或改为 `PATH` 中的跨平台裸命令名。
3. **外部平台适配器重装**：`~/AgentWeave/adapters/` 不随 Git 同步；若 `store/sync-policy.json` 引用了外部平台（如 `opencode`）或用户在本机需要它，提示执行 `agentweave adapter add ...`。
4. **全局 Hooks 按需桥接**：本机用户级全局 Hooks 不在 `store/` 中托管；运行一次 `agentweave inspect --json`，如新机缺少关键全局 Hook，按「配方 9」完成桥接。

#### 四、升级 CLI 后顺手同步官方 Skill

`agentweave self-update` 仅原地升级 `@agentweave/cli` 本体并平滑重启已开启的开机守护，**不会自动更新已安装到各平台的 `agentweave` 官方插件（`agentweave-cli` / `agentweave-core` Skills）**。执行完 `self-update --apply --yes` 后，建议提醒用户顺手更新官方 Skill：

- 若官方插件已入中央仓库：运行 `agentweave github check --json` + `agentweave github sync <SOURCE_ID> --yes --json` + `agentweave sync --all --apply --yes --json`；
- 若走独立直装：运行 `npx @agentweave/install bosens-China/AgentWeave --all -y --json`。

```sh
# 常用日常命令速查
agentweave remote status --json                   # 查看同步状态、冲突列表、跨系统告警（runtime.lastWarnings）、守护进程与开机自启
agentweave remote config --interval 120 --no-notify --json  # 持久化修改轮询间隔与通知等开关
agentweave remote sync --json                     # 手动双向同步（拉取 + 删旧 + 分发 + 推送）
agentweave remote watch --once --json             # 执行一次守护进程检查（适合排查验证）
agentweave remote autostart disable --json        # 关闭开机自启
agentweave remote disconnect --yes --json         # 解除远程绑定并停守护（保留本地 store/）
agentweave self-update --dry-run --json           # 预览 CLI 自更新与识别到的包管理器
agentweave self-update --apply --yes --json       # 原地升级 @agentweave/cli 并平滑重启开机守护
```
