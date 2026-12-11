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

AgentWeave 面向多 Agent 日常协作场景，集中管理 **Skills、MCP、全局规则和插件**。内置支持 Codex、Claude Code、Cursor、Antigravity 和 Pi，并可通过外部适配器扩展更多平台。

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
