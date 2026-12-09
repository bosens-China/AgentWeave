# AgentWeave

AgentWeave 集中管理本机各 AI Coding Agent 的用户级全局 Skills、MCP、全局规则和插件，同时提供跨平台插件工程构建与独立安装工具链。

## 公开 npm 包

| 包名                     | 命令行入口                                      | 职责                                                                                         |
| :----------------------- | :---------------------------------------------- | :------------------------------------------------------------------------------------------- |
| `@agentweave/core`       | `agentweave-core`                               | 跨平台插件源码模型、编译器、提取器、适配器 SDK（`defineConfig` / `defineAdapter`）与构建 CLI |
| `@agentweave/install`    | `agentweave-install`                            | 零运行时依赖的独立安装器 CLI，消费 `agentweave-build.json` 将插件包安装到全局平台            |
| `@agentweave/cli`        | `agentweave`                                    | 管理型 CLI + 内置本地 Web 界面（`agentweave ui`），1:1 管理中央仓库与多平台同步              |
| `@agentweave/adapter-pi` | `agentweave adapter add @agentweave/adapter-pi` | 官方维护的 Pi 平台适配器，按需安装                                                           |

## 内置 Skills

- `skills/agentweave-cli/`：辅助 Agent 通过 `@agentweave/cli` 管理本机中央仓库与全局同步（与 `agentweave ui` 界面功能 1:1 一致）。
- `skills/agentweave-core/`：面向 Agent 编写 `agentweave/` 跨平台插件、社区平台适配器、`@agentweave/core` 构建与 `@agentweave/install` 安装指南。

[使用文档](apps/docs/docs/guide/getting-started.md) · [开发说明](apps/docs/docs/development.md#本地开发)
