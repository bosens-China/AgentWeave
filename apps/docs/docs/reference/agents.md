# 支持的 Agent

以下能力适用于本机的用户级全局配置。CLI 用下表的标识选择目标，网页显示平台名称。

## 内置核心平台

内置核心聚焦 4 个全插件主力平台：

| Agent           | CLI 标识      | Skills 目录                  | MCP  |                       全局规则（区块托管）                       |                 完整插件                  |
| :-------------- | :------------ | :--------------------------- | :--: | :--------------------------------------------------------------: | :---------------------------------------: |
| **Codex**       | `codex`       | `~/.agents/skills`（共享池） | 支持 |         `~/.codex/AGENTS.md`（或 `AGENTS.override.md`）          |                支持（CLI）                |
| **Claude Code** | `claude`      | `~/.claude/skills`           | 支持 |                      `~/.claude/CLAUDE.md`                       |                支持（CLI）                |
| **Cursor**      | `cursor`      | `~/.agents/skills`（共享池） | 支持 | `~/.cursor/rules/agentweave.mdc`（自动维护 `alwaysApply: true`） |             支持（本地目录）              |
| **Antigravity** | `antigravity` | `~/.gemini/config/skills`    | 支持 |                      `~/.gemini/GEMINI.md`                       | 支持（`plugin.json` + `mcp_config.json`） |

Codex 与 Claude Code 的完整插件安装与卸载调用各自 CLI；Cursor（`~/.cursor/plugins/local/`）与 Antigravity（`~/.gemini/config/plugins/`）直接写入插件目录。

## 外部平台插件（纯 TypeScript 统一协议）

内置 4 家之外的平台通过纯 TypeScript 外部插件接入（保存在中央仓库 `adapters/`，运行时通过 `jiti` 直接加载 `.ts`，无需预编译为 JS，不再支持 `.json` / `adapter.json` 适配器），按插件能力分为三档：

1. **支持完整插件（`pluginSupport: "full"`）**：通过 `defineAdapter(...)` 声明 `pluginSpec`（或自定义驱动），自动享有跨平台 7 项能力编译、`agentweave-build.json` 声明式安装步骤与 `.<targetId>/` 叠加。
2. **支持部分插件（`pluginSupport: "partial"`）**：官方 Pi 适配器 `@agentweave/adapter-pi` 通过 Pi 本地包交付 Skills，MCP 由核心按 `parent` 拆包补发。Pi 通过插件机制按需接入。
3. **拆包分发（`pluginSupport: "none"`）**：声明平台基础目录、`mcp` 与 `instructions` 路径，核心自动提取插件里的 Skills 与 MCP 按 `parent` 拆包分发，随插件最新版同步增删。

### 示例：纯 TypeScript 外部平台插件

```ts
import { defineAdapter } from '@agentweave/core'

export default defineAdapter({
  id: 'opencode',
  name: 'OpenCode',
  root: '~/.config/opencode',
  usesSharedSkills: true,
  skills: '~/.config/opencode/skills',
  flatSkills: true,
  instructions: '~/.config/opencode/AGENTS.md',
  mcp: {
    path: '~/.config/opencode/opencode.json',
    key: 'mcp',
    format: 'jsonc',
    variant: 'opencode',
  },
  detectCommands: ['opencode'],
})
```

### 安装与管理外部平台插件

- **npm 平台插件**：支持从 npm 搜索并安装，按包名前缀区分官方（`@agentweave/adapter-*`）与社区（`agentweave-adapter-*`）插件。
  - CLI：`agentweave adapter search [KEYWORD]`、`agentweave adapter add @agentweave/adapter-<name>`
  - 网页：在「平台」页点击「添加平台插件」搜索并一键安装。
- **Pi**：运行 `agentweave adapter add @agentweave/adapter-pi` 安装。从本仓库开发或试用时，运行 `agentweave adapter add ./packages/adapter-pi`。
- **本地 TS 插件**：使用 `agentweave adapter add ./my-adapter` 安装插件目录，或传入单个 `.ts` 文件。
- **实时热刷新**：通过 CLI 或网页增删外部平台插件后，打开的网页会自动通过 WebSocket 刷新平台列表与同步状态，并同步启用该平台的本机发现、GitHub 兜底发现与跨平台分发。

## 全局规则区块（`AGENTS.md`）

AgentWeave 仅读写目标全局规则文件中的专属注释区块，区块外内容（第三方工具注入或平台专属规则）保持原样：

```markdown
<!-- agentweave:start -->

统一的个人全局规则

<!-- agentweave:end -->
```

## MCP 连接方式

AgentWeave 中央仓库使用独立中立 JSON 格式（`store/mcp.json`），以 MCP `2026-07-28` 规范的两种标准连接方式为基准：本地启动命令（stdio）与远程地址（Streamable HTTP），兼容旧版 SSE 并在导入与分发时自动完成跨平台转换。[MCP 官方规范](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports)
