# AgentWeave 产品需求

AgentWeave 是面向本机用户级全局配置的 Agent 资源平台，由四块清晰、正交的能力组成：

1. **统一标准协议（`@agentweave/protocol`）**：定义中立插件目录规范、标准 MCP 模型、统一纯 TypeScript 平台插件协议（`defineAdapter`）与自描述构建安装清单（`agentweave-build.json`）。
2. **Core 构建核心（`@agentweave/core`）**：类 Vite 工程体验（`agentweave/` + `agentweave.config.ts`），本地 / CI 阶段一次性编译多平台成品包并产出含声明式安装步骤的 `agentweave-build.json`。
3. **独立安装器 CLI（`@agentweave/install`）**：零运行时依赖的极简 `npx` 包，拉取远程 Git 仓库（克隆到临时目录并自动清理）或本地构建目录，严格消费 `agentweave-build.json` 安装到 1 个或多个本机全局平台。
4. **中央仓库、Web 界面与管理型 CLI（`agentweave-cli` + `apps/web`）**：中立存储本机资源，提供简洁流畅的本地 Web 界面与 1:1 对标的管理型 CLI（含非交互与 `--json` 输出）。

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
  - MCP：`store/mcp.json`（独立中立 JSON 标准格式，基于 MCP `2026-07-28` 的 `stdio` 与 `streamable-http` 并兼容旧版 `sse`，统一 `${VAR}` / `${PLUGIN_ROOT}` / `enabled` / `options.<targetId>`）
  - 插件：`store/plugins/<id>/`（保留原始标准或平台结构，不强行注入 `.codex-plugin/plugin.json`）
  - 外部平台插件：`adapters/<id>/`（纯 TypeScript 模块，不再支持 `.json` / `adapter.json` 适配器）

## 内置平台与纯 TS 外部平台插件

- **内置 4 大主力平台**全部支持完整插件、Skills、MCP 与全局规则：
  - **Codex**（`codex`）：共享技能池 `~/.agents/skills`、`~/.codex/config.toml`、`~/.codex/AGENTS.md`（含 `AGENTS.override.md`）、原生 CLI 插件。
  - **Claude Code**（`claude`）：`~/.claude/skills`、`~/.claude.json`、`~/.claude/CLAUDE.md`、原生 CLI 插件。
  - **Cursor**（`cursor`）：共享技能池 `~/.agents/skills`、`~/.cursor/mcp.json`、`~/.cursor/rules/agentweave.mdc`（自动维护 `alwaysApply: true` 头与区块）、本地目录插件 `~/.cursor/plugins/local/`。
  - **Antigravity**（`antigravity`）：`~/.gemini/config/skills`、`~/.gemini/config/mcp_config.json`、`~/.gemini/GEMINI.md`、目录插件 `~/.gemini/config/plugins/`。
- **纯 TypeScript 外部平台插件**：
  - 无论 Core 构建插件还是 Web / CLI 平台插件，统一使用 TypeScript（`defineAdapter(...)`），运行时通过 `jiti` 直接加载 `.ts`（兼容 `node_modules` 内纯 TS npm 包、解压目录及 `@agentweave/core` 别名），不要求预先编译为 JS。
  - 按插件能力分为三档：`full`（完整目录插件，零代码声明 `pluginSpec` 或自定义驱动）、`partial`（部分插件，如 Pi 示例交付 Skills 本地包，MCP 自动拆包补发）、`none`（自动拆包分发 Skills 与 MCP，按 `parent` 追踪归属）。
  - **npm 平台插件安装**：按包名前缀区分 **`内置`**（`@agentweave/adapter-*`）与 **`外部`**（`agentweave-adapter-*`），仅下载解压包内源码与 `package.json`，不执行 npm 生命周期脚本。
  - Web「平台」页仅保留已接入平台卡片（兼具发现导入与分发导出能力）与 npm-only「添加平台插件」入口；CLI 提供 `agentweave adapter list|search|add|remove`。

## 全局规则（区块托管）

- 维护一份统一的个人全局规则正文（`store/AGENTS.md`），Web 侧边栏独立为「全局规则」页，仅保留 **从其他 Agent 导入**、**保存**、**分发到平台** 3 个核心操作；管理 CLI 提供 1:1 对应的 `agentweave rules show|set|import|sync`。
- 分发到本机已安装的支持平台时，仅读写目标文件内的 `<!-- agentweave:start --> ... <!-- agentweave:end -->` 区块，保留区块外原有内容；若目标平台已安装但尚未创建规则文件（如 Cursor 首次写入 `~/.cursor/rules/agentweave.mdc`），自动创建目录与文件。未安装平台不展示不打扰。

## 发现、导入与分发

- **发现优先级与去重**：本机发现与 GitHub 来源同时发现插件、Skills 与 MCP。插件严格按 ① 标准协议 `agentweave/` → ② 内置 4 家原生格式（按 `agentweave-build.json` 去重） → ③ 已接入外部平台插件顺序发现；跨平台内容相同的资源合并去重；同名但文件存在差异的多平台版本在 Web 本机发现中合并为 1 行展示，点击可展开切换来源平台版本。
- **零噪音展示**：
  - 已导入且内容一致的资源（`status === 'same'`）与平台内置项在 Web 本机发现中完全隐藏、不提供显示开关。
  - 同步预览表隐藏所有「保留」项与平台内置项，且内置项不参与同步；「注意」仅保留真正需人工留意的风险（如超字符上限、缺环境变量、新增 MCP、不支持 hooks 等）。
- **共享技能池（`~/.agents/skills`）**：后台自动通过引用账本（`~/.agentweave/distribution/shared-skills.json`）维护跨平台共享引用，避免单平台移除误删其他平台正在使用的 Skill。

## Core 构建与独立安装器（`@agentweave/core` + `@agentweave/install`）

- `@agentweave/core` 提供 `defineConfig`、`defineAdapter` 与 `agentweave-core build`：读取固定源码目录 `agentweave/`，轻量转换元信息、Skills、MCP、Agents、Rules，并原样叠加 `.<targetId>/` 平台私货；输出多平台成品包、可选 `marketplace.json` 及含声明式安装步骤（`native-cli`、`copy-dir`、`copy-skills`、`merge-json`、`register-json-array`）的 `agentweave-build.json`。
- `@agentweave/install`（`npx @agentweave/install <repo|dir> [-t AGENT ...] [--all] [--dry-run] [--yes] [--json]`）零运行时依赖，自动浅克隆远程仓库至临时目录并在退出时清理，严格按 `agentweave-build.json` 执行全局安装并拦截路径穿越与越权符号链接。

## Web 与管理型 CLI（1:1 对标）

- Web 采用极简 4+1 导航：**资源库（插件 / Skills / MCP）**、**全局规则**、**发现与导入（本机发现 / GitHub 来源）**、**平台**、**设置**；保存中央资源仅等待轻量刷新，同步状态与 GitHub 检查后台静默更新。
- 管理型 CLI（`agentweave`）与 Web 能力 1:1 对齐，所有读写查询均支持 `--json` 与非交互参数（`--yes` / `--apply`），便于终端脚本与 AI Agent 直接调用。

安装与使用见 [快速上手](../apps/docs/docs/guide/getting-started.md) 与 [CLI 命令](../apps/docs/docs/reference/cli.md)。
