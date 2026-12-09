---
name: agentweave
description: Use the AgentWeave management CLI (`agentweave`) to inspect, import, create, edit, and sync global user-level Skills, MCP servers, global rules (`AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / Cursor `.mdc`), plugins, GitHub sources, and pure-TypeScript external platform plugins across local AI coding agents (Codex, Claude Code, Cursor, Antigravity, and installed external adapters). Trigger whenever the user or an agent wants to manage central AgentWeave configs, operate `agentweave` from the terminal, sync global rules or skills/MCP/plugins between local agents, or manage GitHub sources and npm platform plugins.
---

# AgentWeave 管理端 CLI 使用指南

`agentweave` 是与 AgentWeave 本地 Web 界面 1:1 对标的管理型 CLI，用来管理本机用户级全局资源（Skills、MCP、全局规则、插件），并通过中立中央仓库（默认 `~/AgentWeave/store/`）在多个 AI Coding Agent 之间同步。

> **定位区分**：
>
> - 本 Skill 覆盖**管理型 CLI（`agentweave`）**，负责本机中央仓库的日常管理、导入、全局规则维护与跨平台同步。
> - 如果你要**编写跨平台插件源码、用 `@agentweave/core` 构建成品包、编写外部平台 TS 插件，或用 `npx @agentweave/install` 一键安装远程/本地构建产物**，请使用 `agentweave-plugin-and-install` Skill。

---

## 核心原则（Agent 调用必读）

1. **仅管全局，不管项目级**：所有命令均操作本机用户级全局配置（`~/.codex`、`~/.claude`、`~/.cursor`、`~/.gemini`、`~/.agents/skills` 等），不会改动具体业务代码仓库。
2. **中立中央仓库**：默认路径为 `~/AgentWeave/store/`（可通过 `--root PATH` 或 `AGENTWEAVE_HOME` 覆盖）：
   - 全局规则：`store/AGENTS.md`（纯 Markdown 正文，不含注释标记）
   - Skills：`store/skills/<id>/SKILL.md`
   - MCP：`store/mcp.json`（中立标准 JSON 格式，支持 `stdio`、`streamable-http`、`sse`）
   - 插件：`store/plugins/<id>/`
   - 外部平台插件：`adapters/<id>/`（纯 TypeScript 模块，运行时 `jiti` 直接加载）
3. **非交互调用优先 `--json`**：所有读取、扫描、预览类命令均支持 `--json`，便于准确提取 `id`、`revision`、`changes`、`issues`、`missing`。
4. **先预览，再写入**：`sync`、`rules sync`、`github sync`、`save --overwrite`、`remove`、`source save` 在不传 `--apply` / `--yes` 时仅做安全预览；确认无误后再加 `--apply --yes` 或 `--yes`。
5. **内置与扩展平台标识**：
   - 内置 4 大主力平台：`codex`、`claude`、`cursor`、`antigravity`
   - 外部平台（如 `pi`、`opencode` 等）：通过 `agentweave adapter add` 安装纯 TS 插件后自动纳入，实际可用列表以 `agentweave targets --json` 为准。
6. **资源键格式**：
   - 类型 `KIND`：`plugin` | `skill` | `mcp` | `instructions`
   - 资源键 `KIND:ID`：如 `skill:code-review`、`mcp:docs`、`plugin:review-kit`、`instructions:agents`
   - 插件内子组件：`plugin:<PLUGIN_ID>/<KIND>:<COMPONENT_ID>`

---

## 命令速查

### 1. 状态、目标与本地 Web

```sh
agentweave status --json                 # 查看中央仓库资源、跨平台同步状态、本机变化与 GitHub 状态
agentweave targets --json                # 列出本机已检测到的 Agent 及支持的能力
agentweave targets <AGENT> --json        # 查看指定 Agent 的 MCP 传输方式与全局规则路径
agentweave capabilities --json           # 查看 CLI 版本、API 版本与能力清单
agentweave ui [--no-open] [--port PORT]  # 启动本地 Web 界面（默认 http://127.0.0.1:10107）
agentweave check-update --json           # 检查 CLI 版本更新
```

### 2. 本机发现与导入（Local Discovery）

```sh
agentweave init [--skip] [--yes] [--json] # 首次扫描导入（--skip 直接初始化空仓库）
agentweave scan [AGENT ...] [--all] [--json]
# 文本模式默认隐藏已导入且一致（status=same）与平台内置项；传 --all 查看全部；--json 返回完整结构

agentweave import <ID...> [--replace <ID> ...] --json
```

查看或修复扫描出的本机原始文件（例如损坏的 Skill / MCP 配置）：

```sh
agentweave source files <SCAN_ID> --json
agentweave source read <SCAN_ID> [--path <REL_PATH>] --json
agentweave source save <SCAN_ID> --file <LOCAL_FILE> [--path <REL_PATH>] --revision <REV> --yes --json
```

> `source save` 成功后返回 `updatedId`，随后可执行 `agentweave import <updatedId> --json` 导入。

### 3. 中央仓库管理（插件 / Skills / MCP）

```sh
agentweave list [KIND] --json                     # 列出全部或按 plugin/skill/mcp/instructions 过滤
agentweave show <KIND:ID> --json                  # 导出完整资源 JSON（含 revision，便于编辑后 save）
agentweave show <KIND:ID> [--file <REL_PATH>]     # 查看资源详情、插件子组件或指定文本文件内容

# 新建本地资源（--tag 可重复传入）
agentweave create skill <ID> --description "<DESC>" --file <BODY.md> [--tag <TAG> ...] --json
agentweave create mcp <ID> --command <PROG> [--arg <ARG> ...] [--env KEY=VALUE ...] [--tag <TAG> ...] --json
agentweave create mcp <ID> --url <URL> [--transport streamable-http|sse] [--header KEY=VALUE ...] [--tag <TAG> ...] --json
agentweave create instructions <ID> --file <RULES.md> [--tag <TAG> ...] --json

# 从 JSON 保存或覆盖（覆盖需携带 show --json 的 revision 或 --revision REV）
agentweave save <RESOURCE.json> [--overwrite --yes] [--revision <REV>] --json

# 删除中央资源（仅删中央仓库副本，不影响已分发到各平台的本地文件）
agentweave remove <KIND:ID> --yes --json
```

### 4. 全局规则管理（`rules`，别名 `instructions`）

仅读写各平台规则文件中的 `<!-- agentweave:start --> ... <!-- agentweave:end -->` 区块，区块外原有内容保持不动。已安装但尚未创建规则文件的平台（如 Cursor `~/.cursor/rules/agentweave.mdc`）会在分发时自动创建目录和文件（Cursor 自动附加 `alwaysApply: true` 头）；未安装平台自动忽略。

```sh
agentweave rules show --json                                  # 查看中央 store/AGENTS.md 内容
agentweave rules set --text "<规则正文>" --json                # 直接写入/更新中央全局规则
agentweave rules set --file <RULES.md> --json                 # 从 Markdown 文件写入/更新中央全局规则
agentweave rules import <AGENT> --json                        # 读取指定平台的全局规则（自动提取区块或去 .mdc 头）
agentweave rules import <AGENT> --save --json                 # 导入并直接保存到中央仓库
agentweave rules sync [--target <AGENT> ...] --json           # 预览全局规则分发差异
agentweave rules sync [--target <AGENT> ...] --apply --yes --json  # 确认写入各已安装平台
```

### 5. 跨平台同步与分发（`sync`）

同步预览自动保护平台内置项且不展示「保留」噪音；支持共享技能池 `~/.agents/skills` 引用计数，避免误删其他平台仍在使用的 Skill。

```sh
# 单平台预览 / 应用（省略 KIND 时同步该平台支持的全部类型）
agentweave sync <AGENT> [KIND ...] --json
agentweave sync <AGENT> [KIND ...] --apply --yes --json

# 仅分发指定单项或插件内子组件（不删除该平台上的其他资源）
agentweave sync <AGENT> --resource <KIND:ID> --apply --yes --json
agentweave sync <AGENT> skill --resource plugin:<PLUGIN_ID>/skill:<SKILL_ID> --apply --yes --json

# 多平台 / 全平台批量分发
agentweave sync --all [KIND ...] --json
agentweave sync --all --target codex --target cursor --apply --yes --json

# 高级冲突与清理授权（按需传入）
#   --prefer-component plugin:<P>/skill:<S>     (单平台)
#   --prefer-component-on <AGENT>=<KEY>         (多平台)
#   --clean-shared / --clean-shared-on <AGENT>
#   --clean-duplicates / --clean-duplicates-on <AGENT>
```

### 6. GitHub 来源管理（`github`）

按固定三级优先级发现仓库内容：① 标准协议 `agentweave/` → ② 内置 4 平台原生格式（按 `agentweave-build.json` 自动去重） → ③ 已安装外部平台插件兜底。

```sh
agentweave github list --json                                # 离线列出已添加的 GitHub 来源与 SOURCE_ID
agentweave github preview <URL> [--all] --json               # 预览可导入的插件/Skills/MCP、revision 与候选 ID
agentweave github add <URL> [ID ...] [--replace <ID> ...] [--revision <REV>] --json
agentweave github check --json                               # 检查所有来源是否有远程更新
agentweave github sync <SOURCE_ID> --json                    # 预览远程更新变更
agentweave github sync <SOURCE_ID> --yes [--replace-shared] --json
```

### 7. 外部纯 TS 平台插件管理（`adapter`）

统一使用 TypeScript 插件（`defineAdapter(...)`），支持 npm 包与本地 `.ts` 文件/目录；npm 搜索结果自动区分 `[内置]`（`@agentweave/adapter-*`）与 `[外部]`（`agentweave-adapter-*`）。

```sh
agentweave adapter list --json                # 列出已接入的外部平台插件
agentweave adapter search [KEYWORD] --json    # 从 npm 搜索官方或社区平台插件
agentweave adapter add <NPM_PKG|DIR|FILE.ts> --json  # 安装 npm 包或本地纯 TS 插件（不执行 npm 脚本）
agentweave adapter remove <ID> --json         # 移除外部平台插件
```

---

## 高频操作配方（Agent 工作流）

### 配方 1：从 Codex 同步全局规则到本机全部已装 Agent（含 Cursor / Antigravity）

```sh
agentweave rules import codex --save --json
agentweave rules sync --json                  # 预览将修改或新建的文件
agentweave rules sync --apply --yes --json    # 写入全部已安装平台
```

### 配方 2：把 Cursor 上新装的插件导入中央仓库并分发到 Codex 和 Antigravity

```sh
agentweave scan cursor --json
# 从 candidates 中取出目标 plugin 的 id（如 local:cursor:plugin:demo）
agentweave import <CANDIDATE_ID> --json
agentweave sync --target codex --target antigravity --resource plugin:demo --json
agentweave sync --target codex --target antigravity --resource plugin:demo --apply --yes --json
```

### 配方 3：安全修改中央仓库里的某个 MCP 配置

```sh
agentweave show mcp:docs --json > /tmp/mcp-docs.json
# 编辑 /tmp/mcp-docs.json 中的 config / tags（保留原 revision 字段）
agentweave save /tmp/mcp-docs.json --overwrite --yes --json
agentweave sync --all mcp --resource mcp:docs --apply --yes --json
```

### 配方 4：接入第三方平台（如 Pi / OpenCode）并立刻参与全量同步

```sh
agentweave adapter add ./examples/pi-adapter --json   # 或 npm 包名 agentweave-adapter-pi
agentweave targets --json                             # 确认 pi 已出现在目标列表
agentweave sync pi --json                             # 预览同步计划
agentweave sync pi --apply --yes --json               # 执行同步
```

### 配方 5：非交互接入 GitHub 仓库资源

```sh
agentweave github preview https://github.com/owner/repo --json
# 选出 status === "new" 的 id；需要覆盖中央已有项时用 --replace <id>
agentweave github add https://github.com/owner/repo <ID1> --replace <ID2> --revision <REV> --json
```
