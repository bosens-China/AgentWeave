---
name: agentweave-cli
description: Use the AgentWeave management CLI (`@agentweave/cli` / `agentweave`) with 1:1 parity to the local Web UI (`agentweave ui`) to inspect, import, create, edit, and sync global user-level Skills, MCP servers, global rules (`AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / Cursor `.mdc`), plugins, sync profiles, GitHub sources, and external platform adapters across local AI coding agents (Codex, Claude Code, Cursor, Antigravity, Pi). Trigger when managing central AgentWeave configs, launching `agentweave ui`, inspecting or cleaning orphaned plugin rule blocks (`rules inspect` / `rules clean`), cleaning verified old plugin or temp directory residuals (`plugin cleanup`), or syncing resources between local agents.
---

# AgentWeave 管理端 CLI（与 Web UI 1:1 对标）

`@agentweave/cli`（命令行 `agentweave`）内置了本地 Web 管理界面（`agentweave ui`），并且 CLI 命令与 Web 界面的全部功能保持 **1:1 一致**，均直接操作同一份中立中央仓库（默认 `~/AgentWeave/store/`）。

> **技能边界**：
>
> - 本 Skill（`agentweave-cli`）负责**本机多 Agent 全局配置大管家**：启动 Web 界面、扫描/导入本机资源、维护中央仓库（`~/AgentWeave/store/`）与全局规则、配置平台关注类型、跨平台同步分发（含无插件包平台拆包）、管理 GitHub 来源与外部平台适配器。已纳管进中央仓库的插件统一由管理端更新与卸载，未纳管的独立安装插件在同步时默认受保护不被误删。
> - 如果你要**面向工程编写 `agentweave/` 跨平台插件源码、配置 `agentweave.config.ts`、编写社区平台适配器（`defineAdapter`）、用 `@agentweave/core` 构建成品包，或通过 `npx @agentweave/install` 无状态一键直装/卸载单个成品插件（不建中央仓库）**，请使用 `agentweave-core` Skill。

---

## Web UI 页面 ↔ CLI 命令 1:1 对照表

| Web 界面页面                         | 核心功能                                                              | 对应 CLI 命令                                                                       |
| :----------------------------------- | :-------------------------------------------------------------------- | :---------------------------------------------------------------------------------- |
| 启动界面                             | 打开内置本地 Web 管理台                                               | `agentweave ui [--port PORT] [--no-open]`                                           |
| `/plugins` 插件（默认首页）          | 查看中央插件包及其组件、分发到原生/部分/拆包复用平台                  | `agentweave list plugin` / `show plugin:<ID>` / `sync ... plugin`                   |
| `/resources` Skills & MCP            | 管理独立 Skills 与 MCP：列表、详情、新建、编辑 JSON、删除、npm 包分发 | `agentweave list skill\|mcp` / `show` / `create` / `save` / `remove` / `distribute` |
| `/instructions` 个人规则             | 查看/编辑中央 `store/AGENTS.md`、从平台导入（自动过滤插件块）、分发   | `agentweave rules show\|set\|import\|sync`                                          |
| `/instructions-inspect` 平台规则检查 | 只读查看各平台真实全局规则文件、扫描插件规则区块状态并 Diff 预览清理  | `agentweave rules inspect` / `rules clean [--plugin NAME ...] [--apply]`            |
| `/local` 本机发现                    | 扫描新项/冲突/异常/重复副本、编辑原文件、导入                         | `agentweave init` / `scan` / `source` / `import`                                    |
| `/github` GitHub 来源                | 预览与导入（支持 `owner/repo`、分支、Releases、子目录）、检查与更新   | `agentweave github list\|preview\|add\|check\|sync`                                 |
| `/agents` 平台、适配器与残留清理     | 检测平台能力档位、同步关注配置、管理外部适配器、预览并清理已核实残留  | `agentweave targets` / `profile` / `sync` / `adapter` / `plugin cleanup`            |
| `/settings` 设置                     | 指定仓库根目录、查看能力版本、检查更新                                | `--root PATH` / `AGENTWEAVE_HOME` / `capabilities` / `check-update`                 |
| 跨平台插件构建、聚合更新与打包       | 合并本机外部适配器构建（含多仓聚合 `imports`）、更新锁文件与打包归档  | `agentweave build` / `agentweave update` / `agentweave pack`                        |

---

## 核心原则（Agent 调用必读）

如果用户通过独立安装器更新过已同步的插件，先查看同步预览中的冲突。默认保留平台版本。需要保留平台改动时先从「本机发现」重新导入，只有用户明确选择覆盖后才用中央版本替换。规则检查显示「入口未核验」时，先检查插件链接，不能将该区块视为卸载残留。

1. **仅管全局，不管项目级**：所有命令均操作本机用户级全局配置（`~/.codex`、`~/.claude`、`~/.cursor`、`~/.gemini`、`~/.agents/skills` 等），不会修改业务代码仓库。
2. **中立中央仓库**：默认位于 `~/AgentWeave/store/`（可通过 `--root PATH` 或 `AGENTWEAVE_HOME` 覆盖）：
   - 全局规则：`store/AGENTS.md`（纯 Markdown 正文，不含注释标记）
   - Skills：`store/skills/<id>/SKILL.md`
   - MCP：`store/mcp.json`（中立标准 JSON 格式，支持 `stdio`、`streamable-http`、`sse`）
   - 插件：`store/plugins/<id>/`（导入常规内置平台插件时自动无感归一化为标准协议，并将平台专有 MCP 字段保入 `options.<targetId>`；同语义且语法合法的 JSON 缩进/键序与换行差异不会触发误报漂移）
   - 外部平台适配器：`adapters/<id>/`（支持纯 TS 与已编译 `.js`/`.mjs` npm 包）
3. **非交互调用优先 `--json`**：读取、扫描、预览与执行类命令统一加 `--json`，便于准确提取 `id`、`revision`、`changes`、`skillConflicts`、`issues`、`missing`。耗时命令（`sync --apply`、`github preview/add/sync`、`adapter add`、`plugin cleanup`）在交互终端下自动输出实时步骤进度，非 TTY 自动降级为逐行日志，传 `--json` 时全程静默以保证纯 JSON 输出。
4. **先预览，再写入**：`sync`、`rules sync`、`rules clean`、`distribute`、`github sync`、`save --overwrite`、`remove`、`source save` 默认安全预览或要求确认；AI Agent 非交互执行时先预览，再显式传 `--apply --yes` 或 `--yes`。
5. **内置与扩展平台标识**：
   - 官方内置 5 大平台：`codex`、`claude`、`cursor`、`antigravity`、`pi`（统一注册于仓库 `adapters/`）
   - 外部平台（如 `opencode` 等自定义平台）：通过 `agentweave adapter add` 接入后自动纳入，实际列表以 `agentweave targets --json` 为准。
6. **资源键格式**：
   - 类型 `KIND`：`plugin` | `skill` | `mcp` | `instructions`
   - 资源键 `KIND:ID`：如 `skill:code-review`、`mcp:docs`、`plugin:review-kit`、`instructions:agents`
   - 插件内子组件：`plugin:<PLUGIN_ID>/<KIND>:<COMPONENT_ID>`

---

## 命令完整手册

### 1. 启动 Web UI、状态与元信息

```sh
agentweave ui [--port PORT] [--no-open]  # 启动内置本地 Web 界面（默认 http://127.0.0.1:10107）
agentweave status --json                 # 查看中央仓库、跨平台同步状态、本机变化（过滤口径与 scan 一致）
agentweave targets --json                # 列出本机已检测到的 Agent 及支持的资源类型
agentweave targets <AGENT> --json        # 查看指定 Agent 的 MCP 传输方式、共享技能池与全局规则路径
agentweave capabilities --json           # 查看 CLI 版本、API 版本与能力清单
agentweave check-update --json           # 检查 @agentweave/cli 版本更新
```

### 2. 本机发现、原文件修复与导入（对应 `/local`）

```sh
agentweave init [--skip] [--yes] [--json]
# 首次初始化并扫描导入（--skip 直接初始化空仓库）

agentweave scan [AGENT ...] [--kind KIND ...] [--all] [--json]
# 文本模式默认展示 8 位短 ID、资源类型、冲突原因（版本/文件数/规则/Hooks/MCP 端点）及「重复副本（内容相同）」提示；
# 默认隐藏已导入且一致（status=same）与内置项；传 --all 查看全部；--kind 可按 skill/mcp/plugin/instructions 过滤。

agentweave import <ID...> [--replace <ID> ...] --json
# ID 支持完整扫描 ID 或唯一 ≥6 位前缀（如 scan 输出的 8 位短 ID）；覆盖中央已有冲突项时使用 --replace <ID>。
```

查看或就地修复扫描出的本机原文件（如格式损坏的 Skill / MCP 配置）：

```sh
agentweave source files <SCAN_ID> --json
agentweave source read <SCAN_ID> [--path <REL_PATH>] --json
agentweave source save <SCAN_ID> --file <LOCAL_FILE> [--path <REL_PATH>] --revision <REV> --yes --json
# 均支持唯一 ≥6 位短 ID 前缀；source save 返回 updatedId 后即可 agentweave import <updatedId> --json
```

### 3. 插件与 Skills / MCP 中央仓库管理（对应 `/plugins` 与 `/resources`）

- **插件（`/plugins`）** 与 **独立 Skills / MCP（`/resources`）** 是相互独立的分发通道：
  - 导入后若插件仍是原生格式，先检查清单、钩子匹配条件、MCP 设置和文件权限。往返转换会改变这些内容时，管理端会保留原包。
  - 同步前检查规则写入预览。管理端只静态读取配置，无法确认规则开关时跳过写入。拆包插件仍在使用的规则不属于卸载残留。遇到 MCP 冲突时先选择提供方，再重新预览。
  - 分发插件（`sync ... plugin`）时，支持插件的平台按原生/部分插件安装（自动编译跨平台 `rules/`、`agents/` 与标准 `hooks.json`；Cursor 清单按白名单自动过滤 Codex 专属 `interface` 与 `extensions` 字段；Pi 对含 `package.json.files` 的原生多平台包按白名单裁剪非运行期目录并保留 `pi` 声明路径；Codex 的 `agents/*.md` 会编译为受管 `.toml` 安全写入 `$CODEX_HOME/agents/` 而不覆写用户自建文件；Codex / Claude Code / Pi 等无原生插件规则的平台会自动把混合插件的 `rules/` 降级写入全局规则区块 `<!-- agentweave:<pluginId>:start/end -->`，并在规则移除或插件删除时自动清理），无插件概念的平台（如 OpenCode）自动把插件内 Skills/MCP 拆包写入全局目录；
  - 预览插件同步时检查兼容提醒与 `skillConflicts`：MCP 和 Hooks 中的 `${PLUGIN_DATA}` 会按目标声明保留或映射（Claude Code 自动映射为 `${CLAUDE_PLUGIN_DATA}`），若目标不支持则提醒作者准备备用缓存路径；标准 Hooks 的 `@shell|@file|@mcp` 等工具别名按平台转换，缺少映射或目标格式不支持 `matcher` 时处理器对所有工具触发；若目标散装技能目录存在与插件包同名的 Skill，`skillConflicts` 会列出路径、内容是否一致和软链接指向。默认保留两份。单独同步 Skill 时也会检查已启用插件。若部分插件读取失败，或单独同步 Skill 时无法读取插件列表，仍可写入独立 Skill。系统会提示并跳过本次散装 Skill 清理。确认路径后，可传入 `--clean-duplicates` 清理所选插件或 Skill 对应的私有副本。此选项不会清理共享池。
  - 分发独立 Skills / MCP（`sync ... skill mcp`）时，直接写入全局目录/配置，若覆盖了此前插件拆包写入的同名项完全允许（后写生效），不再跨通道拦截或处理插件与全局副本重复。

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

# 删除中央资源（仅删中央仓库副本；如需同时从已同步平台移除，请配合下方 sync --resource）
agentweave remove <KIND:ID> --yes --json

# 导入并分发本地 npm Bundle 目录（对应 Web 「从本地包分发」）
agentweave distribute --from <DIR> --target <AGENT> [--apply --yes] [--json]
```

### 4. 全局规则管理与平台规则检查（对应 `/instructions` 与 `/instructions-inspect`，别名 `instructions`）

- **个人规则**：仅读写各平台规则文件中的 `<!-- agentweave:start --> ... <!-- agentweave:end -->` 受管区块，区块外原有内容完整保留；从未托管文件导入原文时自动过滤插件规则区块。已安装但尚未建规则文件的平台会在分发时自动创建目录与文件（Cursor 自动维护 `alwaysApply: true` 头）；未安装平台自动跳过。
- **平台规则检查与残留清理**：只读检查本机所有已安装平台的真实全局规则文件，自动扫描 `<!-- agentweave:<pluginName>:start/end -->` 插件规则区块并与各平台实时插件列表比对（标出「生效中」「插件已停用」「已卸载·残留」「入口未核验」）。未核验的符号链接或断链入口标为「入口未核验」，禁止作为残留清理。`rules clean` 默认仅清理已卸载插件的残留区块，也可通过 `--plugin <NAME>` 精准清理指定插件的区块（包括已停用或生效中）；执行清理前先预览，不破坏区块外内容，文件清空时自动删除空文件。

```sh
agentweave rules show --json                                       # 查看中央 store/AGENTS.md 正文
agentweave rules set --text "<规则正文>" --json                     # 直接写入中央全局规则
agentweave rules set --file <RULES.md> --json                      # 从 Markdown 文件写入中央全局规则
agentweave rules import <AGENT> --json                             # 预览指定平台的全局规则（自动提取受管块或过滤插件块）
agentweave rules import <AGENT> --save --json                      # 导入并直接保存到中央仓库
agentweave rules sync [AGENT ...] [--target <AGENT> ...] --json    # 预览全局规则分发差异
agentweave rules sync [AGENT ...] [--target <AGENT> ...] --apply --yes --json  # 确认写入各已安装平台
agentweave rules inspect [AGENT ...] [--target <AGENT> ...] [--raw] --json     # 查看各平台真实全局规则文件与插件区块状态
agentweave rules clean [AGENT ...] [--target <AGENT> ...] [--plugin <NAME> ...] --json                # 预览清理差异（默认仅残留）
agentweave rules clean [AGENT ...] [--target <AGENT> ...] [--plugin <NAME> ...] --apply --yes --json  # 确认执行清理
```

### 5. 平台关注配置与跨平台同步（对应 `/agents`）

同步预览自动保护跨平台内置项（含 Codex/Cursor 内置 MCP），忽略平台专属元数据噪音（如 Codex `agents/openai.yaml`），维护共享技能池 `~/.agents/skills` 引用计数，并对分发账本（`~/.agentweave/distribution/<target>.json`）备份自动去重瘦身（不重复内联组件二进制，同步对齐或被独立安装器接管时自动自愈陈旧幽灵路径；独立安装器安装/升级/卸载后也会同步清理陈旧账本条目）。Windows 下若宿主持有插件子目录句柄导致整目录替换报 `EPERM`/`EBUSY`，管理端会自动回退为可回滚的原地增量文件同步（Pi 升级遇旧摘要目录占用时保留新版本并将旧目录延后清理），无需关闭 Agent；同步完成后还会顺手静默清理已核实的旧版本、临时目录与已释放的空目录残留，也可通过 `agentweave plugin cleanup` 手动预览与确认清理。

```sh
# 平台关注类型配置（对应 Web /agents 详情页勾选「同步类别」）
agentweave profile --json                        # 查看所有平台已保存的关注类型
agentweave profile <AGENT> <KIND ...> --json     # 设置指定平台纳入状态漂移检查与同步的资源类型
agentweave profile <AGENT> --json                # 清除指定平台的关注类型配置

# 单平台预览 / 应用（省略 KIND 时同步该平台支持的全部类型）
agentweave sync <AGENT> [KIND ...] --json
agentweave sync <AGENT> [KIND ...] --apply --yes --json

# 仅同步指定资源或插件子组件（不影响该平台上其他未选中资源）
agentweave sync <AGENT> --resource <KIND:ID> --apply --yes --json
agentweave sync <AGENT> skill --resource plugin:<PLUGIN_ID>/skill:<SKILL_ID> --apply --yes --json

# 已从中央删除的资源，也可用 --resource 精准从目标平台清理（不波及其他本地项）
agentweave sync --all --resource <KIND:ID> --json
agentweave sync --all --resource <KIND:ID> --apply --yes --json

# 多平台 / 全平台批量分发
agentweave sync --all [KIND ...] --json
agentweave sync --all --target codex --target cursor --apply --yes --json

# 高级冲突与清理授权（按需传入）
#   --prefer-component plugin:<P>/skill:<S>     (单平台：同批多插件拆包同名组件冲突时选择版本)
#   --prefer-component-on <AGENT>=<KEY>         (多平台)
#   --clean-shared / --clean-shared-on <AGENT>  (允许清理其他平台仍在引用的共享技能)
#   --clean-duplicates / --clean-duplicates-on <AGENT>  (清理平台私有目录与共享池/插件自带 Skill 撞名的重复散装副本，默认不清理)

# 预览或清理已核实的旧插件、临时目录与遗留空目录残留（支持逗号分隔多平台/多插件）
agentweave plugin cleanup [--target <AGENT,...>] [--plugin <NAME,...>] --dry-run --json
agentweave plugin cleanup [--target <AGENT,...>] [--plugin <NAME,...>] --yes --json
```

### 6. 外部平台适配器管理（对应 `/agents` → 平台适配器）

支持纯 TS 文件/目录及 npm 包（TS 或预编译 `.js`/`.mjs`）；npm 搜索自动区分 `[官方]`（`@agentweave/adapter-*`）与 `[社区]`（`agentweave-adapter-*`）。`agentweave targets` 会清晰显示各平台的插件能力档位（`原生插件` / `部分插件` / `拆包复用`）。

```sh
agentweave adapter list --json                       # 列出已接入的外部平台适配器与加载诊断
agentweave adapter search [KEYWORD] --json           # 从 npm 搜索官方或社区平台适配器
agentweave adapter add <NPM_PKG|DIR|FILE.ts> --json  # 接入 npm 包或本地适配器（不执行 npm 生命周期脚本）
agentweave adapter remove <ID> --json                # 移除已接入的外部平台适配器
```

### 7. GitHub 来源管理（对应 `/github`）

支持 **`owner/repo` 简写**、GitHub 仓库/分支/目录 URL 及 **GitHub Releases 链接**，与 `@agentweave/install` 共用同一套分发协议：

- **自动拉取策略**：传入裸仓库时，默认免 API 限流试探 Release 直链 `agentweave-dist.tar.gz`，命中直接安全解包（自动还原跨平台内容去重归档并兼容旧版普通归档，原始解压支持至 256 MiB），未命中自动回退到 Git 默认分支；也可显式传 `--release` / `--mode` / `--ref` / `--asset` / `--sub-path` 手动指定。
- **双分类资源发现**：同时扫描**插件**（优先标准 `agentweave/` 与 `agentweave-build.json`，无标准插件时回退官方内置平台与已安装外部适配器）以及插件目录之外的**散装 Skills / MCP**（按内置平台与已安装外部适配器规则检索，含 JSONC 与 TOML MCP）。

```sh
agentweave github list --json                                # 离线列出已添加的 GitHub 来源、来源模式与 SOURCE_ID
agentweave github preview <URL|owner/repo> [--mode auto|git|release] [--release] [--ref <REF>] [--asset <FILE>] [--sub-path <DIR>] [--all] --json
agentweave github add <URL|owner/repo> [ID ...] [--mode auto|git|release] [--release] [--ref <REF>] [--asset <FILE>] [--sub-path <DIR>] [--replace <ID> ...] [--revision <REV>] --json
agentweave github check --json                               # 检查所有来源（Git 比 commit，Release 比 tag/资产）是否有远程更新
agentweave github sync <SOURCE_ID> --json                    # 预览远程更新变更
agentweave github sync <SOURCE_ID> --yes [--replace-shared] --json
```

### 8. 插件构建、多仓聚合更新与 Release 打包（合并本机外部适配器）

若仓库 `agentweave.config.*` 配置了跨仓聚合 `imports`，直接将未构建源码仓导入中央仓库时仅包含顶层组件并输出提示；应先通过 `agentweave build` 构建合包（或从已发布的 Release `agentweave-dist.tar.gz` 导入）。

```sh
agentweave build [DIR] [--out DIR] [--target AGENT ...] [--plugin-version VER] [--update] [--override SRC=PATH ...] [--marketplace|--no-marketplace] [--pack [--pack-out FILE]] --json
agentweave update [DIR] [SOURCE ...] [--source SRC ...] [--override SRC=PATH ...] --json
agentweave pack [BUILD_DIR] [--out FILE] --json
```

---

## 高频操作配方（Agent 工作流）

### 配方 1：从 Codex 同步全局规则到本机全部已装 Agent

```sh
agentweave rules import codex --save --json
agentweave rules sync --json
agentweave rules sync --apply --yes --json
```

### 配方 2：扫描并导入本机冲突项或新插件，再分发到其他平台

```sh
agentweave scan --kind plugin --json
# 若存在冲突，检查 candidates[] 中的版本/文件数差异，取目标短 ID 或完整 ID
agentweave import <ID> --json
agentweave sync --all --target codex --target antigravity --resource plugin:<NAME> --json
agentweave sync --all --target codex --target antigravity --resource plugin:<NAME> --apply --yes --json
```

### 配方 3：彻底下线某个 Skill / MCP（删中央 + 精准清理各平台）

```sh
agentweave remove skill:old-skill --yes --json
agentweave sync --all --resource skill:old-skill --json
agentweave sync --all --resource skill:old-skill --apply --yes --json
```

### 配方 4：安全编辑中央仓库中的 MCP 配置并增量分发

```sh
agentweave show mcp:docs --json > /tmp/mcp-docs.json
# 修改 /tmp/mcp-docs.json（保留 revision 字段）
agentweave save /tmp/mcp-docs.json --overwrite --yes --json
agentweave sync --all mcp --resource mcp:docs --apply --yes --json
```

### 配方 5：检查并清理各平台遗留的插件规则区块

```sh
agentweave rules inspect --json
agentweave rules clean --json                  # 预览已卸载插件残留的规则区块
agentweave rules clean --apply --yes --json    # 确认清理全部残留区块
# 如需清理指定插件（如已停用插件）的规则区块：
agentweave rules clean codex --plugin old-kit --apply --yes --json
```

### 配方 6：接入第三方平台（如 OpenCode）并设置关注同步类型

```sh
agentweave adapter add ./adapters/opencode.ts --json   # 或通过 npm 安装 agentweave-adapter-<name>
agentweave targets --json
agentweave profile opencode skill mcp --json
agentweave sync opencode --json
agentweave sync opencode --apply --yes --json
```

### 配方 7：从 GitHub（自动 / 指定分支 / Releases）导入插件并分发

```sh
# 自动优先检测标准 Release 归档（agentweave-dist.tar.gz），无则回退默认分支
agentweave github preview owner/my-skills --json

# 如需显式指定 Release 版本或独立分支：
agentweave github preview owner/my-skills --release --ref v1.0.0 --json
agentweave github preview owner/my-skills --ref dist --json

# 取 preview 返回的候选 ID 与 revision 导入中央仓库，再分发到各平台（原生平台装包，无插件平台自动拆包复用）
agentweave github add owner/my-skills <CANDIDATE_ID> --revision <REV> --release --ref v1.0.0 --json
agentweave sync --all plugin --apply --yes --json
```

### 配方 8：预览并清理各平台已核实的旧插件或临时目录残留

```sh
agentweave plugin cleanup --dry-run --json
agentweave plugin cleanup --yes --json
# 仅针对指定平台或插件清理：
agentweave plugin cleanup --target antigravity,pi --plugin my-plugin --yes --json
```
