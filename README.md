<div align="center">
  <img src="apps/web/public/favicon.svg" alt="AgentWeave" width="56" height="56" />
  <h1>AgentWeave</h1>
  <p>统一管理本机 AI Coding Agent 的用户级全局配置，并提供“写一次、编多端、一键装”的跨平台插件工具链。</p>
  <p>
    <a href="https://www.npmjs.com/package/@agentweave/cli"><img src="https://img.shields.io/npm/v/@agentweave/cli?label=npm&color=2563eb" alt="npm version" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D22.13-4f46e5" alt="Node.js >= 22.13" />
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-64748b" alt="MIT License" /></a>
  </p>
</div>

AgentWeave 面向多 Agent 日常协作场景，集中管理 **Skills、MCP、全局规则和跨平台插件（Skills / MCP / Rules / Agents / 标准 Hooks + 平台私货叠加）**。内置支持 Codex、Claude Code、Cursor、Antigravity 和 Pi（有限支持），并可通过外部适配器扩展更多平台。

```mermaid
flowchart LR
  S1["中央仓库（Skills · MCP · 规则 · 插件）"] --> Core["AgentWeave（AI · CLI · Web UI）"]
  S2["跨平台插件（agentweave/）"] --> Core
  Core --> T1["Codex"]
  Core --> T2["Claude Code"]
  Core --> T3["Cursor"]
  Core --> T4["Antigravity"]
  Core --> T5["Pi / 外部适配器"]
```

## 两种使用方式（按场景选择）

| 使用场景                                                                | 推荐入口                                            | 特点与边界                                                                                               |
| :---------------------------------------------------------------------- | :-------------------------------------------------- | :------------------------------------------------------------------------------------------------------- |
| **只想一键安装/卸载某个插件**（适合贴在插件仓库 README 给终端用户）     | `npx @agentweave/install`                           | 零运行时依赖、装完即走；不建立中央仓库，直接消费 `agentweave-build.json` 写入各平台全局目录              |
| **统一管理本机所有 Agent 的全局配置**（Skills / MCP / 全局规则 / 插件） | `@agentweave/cli`（`agentweave ui` / `agentweave`） | 维护统一中央仓库 `~/AgentWeave/store/`，支持本机导入、规则检查、漂移对比、批量同步与无插件包平台拆包分发 |

> **边界提示**：已由中央仓库（Web UI / `agentweave`）纳管的插件，请统一在管理端更新与卸载，避免与 `npx @agentweave/install` 同时维护同一个插件；未纳管的独立安装插件在同步时默认受保护，不会被误删。

导入插件时，AgentWeave 会检查转换后的文件和权限。无法无损转换的插件保留原格式。同步插件规则时，个人原文会保留，即使它和插件规则完全相同。

编写跨平台插件时，脚本放在 `${PLUGIN_ROOT}`，缓存和索引放在宿主提供的 `${PLUGIN_DATA}`。AgentWeave 保留数据目录占位符，不创建或清理目录。构建或同步提示目标不支持时，请在脚本里准备用户缓存目录作为备用路径。

在 `agentweave/hooks.json` 的 `PreToolUse` 或 `PostToolUse` 中，可用 `"matcher": "@shell|@file|@mcp"` 匹配命令、文件修改和 MCP 调用。普通正则仍可用。若目标缺少任一别名映射，或格式不支持筛选，该处理器会对所有工具触发，构建和同步时会提醒你在脚本里检查 `tool_name`。

## 接入 AI 协作

本仓库本身就是一个标准 AgentWeave 插件，内置 `agentweave-core` 和 `agentweave-cli` 两个官方 Skill。将其安装到本机 Agent 后，日常操作无需记忆命令或手改配置，直接交给 AI 执行即可。

### 安装到本机 Agent

安装到全部已检测平台：

```sh
npx @agentweave/install bosens-China/AgentWeave --all
```

只安装到指定平台（支持 `codex`、`claude`、`cursor`、`antigravity` 和 `pi`，单个或多个均可）：

```sh
npx @agentweave/install bosens-China/AgentWeave -t codex
npx @agentweave/install bosens-China/AgentWeave -t codex,cursor
```

预览将变更的路径，或从本机卸载：

```sh
npx @agentweave/install bosens-China/AgentWeave --all --dry-run
npx @agentweave/install uninstall agentweave --all
```

### 让 AI 接手工作

安装完成后，Agent 会加载两个官方 Skill：

- [`agentweave-core`](agentweave/skills/agentweave-core/SKILL.md)：编写跨平台插件、开发外部平台适配器、构建打包和分发安装。
- [`agentweave-cli`](agentweave/skills/agentweave-cli/SKILL.md)：管理本机中央仓库、导入已有配置、同步全局规则和多平台资源。

之后直接用自然语言向 Agent 提需求即可，例如：

- “把本机 Codex 的全局规则和 Skills 导入中央仓库，再同步到 Cursor 和 Claude Code”
- “把当前仓库改造成 AgentWeave 跨平台插件，并配置构建和 Release 打包”
- “为我的自定义 Agent 写一个 AgentWeave 外部平台适配器”

## Web 界面与 CLI

需要可视化管理，或在终端中直接（或交由 AI Agent）操作中央仓库（默认位于 `~/AgentWeave/store/`）时，全局安装 `@agentweave/cli`：

```sh
npm install -g @agentweave/cli
```

- **Web 界面**：运行 `agentweave ui` 启动本地管理台（默认 `http://127.0.0.1:10107`），集中管理插件、Skills、MCP、全局规则、本机发现、GitHub 来源和外部适配器。
- **管理型 CLI**：与 Web 界面保持 1:1 功能一致。所有写入操作默认先预览差异再确认执行，查询和预览命令均支持 `--json`，适合人机共用。

常用命令：

```sh
agentweave ui             # 启动本地 Web 管理台
agentweave init           # 扫描并导入本机已有 Agent 配置
agentweave scan           # 检查待导入、冲突和异常资源
agentweave rules sync     # 预览全局规则区块同步（不破坏原文件其余内容）
agentweave sync --all     # 预览全平台同步差异（加 --apply 确认写入）
agentweave github add bosens-China/AgentWeave  # 通过管理端导入并分发（适配非插件包平台）
```

完整设计与命令说明见 [docs/PRD.md](docs/PRD.md)。

## License

[MIT](./LICENSE)
