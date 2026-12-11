# AgentWeave

AgentWeave 用于统一管理本机各 AI Coding Agent 的用户级全局 **Skills、MCP、全局规则和插件**，并提供「写一次、编多端、一键装」的跨平台插件构建与独立安装工具链。

> **AI 优先接入**：本仓库自身就是一个标准 [`agentweave/`](agentweave/) 插件，内置 `agentweave-core` 与 `agentweave-cli` 两个官方 Skill。把它装进你的 Agent 后，直接用自然语言让 AI 帮你完成插件编写、打包、安装与跨平台同步即可。

## 让你的 Agent 快速接入

### 方式 1：一行命令安装官方插件（推荐）

适用于支持原生 / 部分插件包的平台（Codex、Claude Code、Cursor、Antigravity、Pi）：

```sh
# 先预览将安装到哪些已检测平台（不修改磁盘）
npx @agentweave/install bosens-China/AgentWeave --all --dry-run

# 安装到本机全部已检测平台（自动拉取最新 GitHub Release 的 agentweave-dist.tar.gz）
npx @agentweave/install bosens-China/AgentWeave --all
```

也可以按平台指定安装或卸载：

```sh
npx @agentweave/install bosens-China/AgentWeave -t codex -t cursor
npx @agentweave/install uninstall agentweave --all
```

### 方式 2：通过管理端导入并分发（适配全部平台）

如果你同时管理不支持独立插件包的平台（例如通过外部适配器接入的 OpenCode），可以直接用管理端 CLI 从本仓库导入并分发：

```sh
npm install -g @agentweave/cli
agentweave github add bosens-China/AgentWeave
agentweave sync --all plugin --apply
```

### 内置的两个官方 Skill

| Skill             | 源码位置                                                                                   | 教 Agent 做什么                                                                                                                                       |
| :---------------- | :----------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentweave-core` | [`agentweave/skills/agentweave-core/SKILL.md`](agentweave/skills/agentweave-core/SKILL.md) | 编写 `agentweave/` 跨平台插件、配置 `agentweave.config.ts`、开发自定义平台适配器、用 `@agentweave/core` 构建打包、用 `@agentweave/install` 安装与卸载 |
| `agentweave-cli`  | [`agentweave/skills/agentweave-cli/SKILL.md`](agentweave/skills/agentweave-cli/SKILL.md)   | 使用 `@agentweave/cli` 与 `agentweave ui`（1:1 一致）扫描导入本机资源、区块托管全局规则、跨平台同步与管理 GitHub 来源 / 外部适配器                    |

装好之后，直接向你的 Agent 提需求即可，例如：

- 「帮我把当前仓库改成 AgentWeave 跨平台插件，并配置好构建和 Release 打包」
- 「帮我把 Codex 的全局规则导入中央仓库，再同步给 Cursor 和 Claude Code」
- 「帮我为我的自定义 Agent 写一个 AgentWeave 外部平台适配器」

---

## 核心模块与公开 npm 包

需要 Node.js 22.13 或更高版本。

| 包名                  | 命令行入口           | 职责                                                                                                       |
| :-------------------- | :------------------- | :--------------------------------------------------------------------------------------------------------- |
| `@agentweave/core`    | `agentweave-core`    | 跨平台插件源码模型、编译器、适配器 SDK（`defineConfig` / `defineAdapter`）与构建打包 CLI                   |
| `@agentweave/install` | `agentweave-install` | 零运行时依赖的独立安装器 CLI，消费 `agentweave-build.json` 或 Release 归档全局安装 / 卸载插件              |
| `@agentweave/cli`     | `agentweave`         | 管理型 CLI + 内置本地 Web 管理台（`agentweave ui`），1:1 管理中央仓库（`~/AgentWeave/store/`）与多平台同步 |

### 1. Core + 独立安装器（插件开发与分发）

本仓库根目录的 [`agentweave/`](agentweave/) 和 [`agentweave.config.ts`](agentweave.config.ts) 就是一份完整的活示例：

```sh
# 从 agentweave/ 构建多平台成品包、agentweave-build.json 与 Release 归档
npx @agentweave/core build . --pack

# 安装本地构建目录 / .tar.gz 归档 / GitHub 仓库或 Release
npx @agentweave/install ./agentweave-dist.tar.gz --all --dry-run
npx @agentweave/install owner/repo --all
```

### 2. Web 界面 + 管理型 CLI（本机资源大管家）

```sh
npm install -g @agentweave/cli

agentweave ui             # 启动内置本地 Web 管理台（默认 http://127.0.0.1:10107）
agentweave init           # 扫描并导入本机已有 Agent 资源
agentweave scan           # 查看待导入、冲突与异常资源
agentweave rules sync     # 预览全局规则区块同步（仅读写 <!-- agentweave:start/end -->，不破坏原文件）
agentweave sync --all     # 预览全平台同步差异（加 --apply 确认写入）
agentweave adapter search # 搜索可接入的外部平台适配器
```

---

## 支持的平台

5 个官方平台已统一内置在 [`adapters/`](adapters/) 中，开箱即用：

| 平台            | CLI 标识      | 插件能力                             | Skills 目录                  | 全局规则（区块托管）             |
| :-------------- | :------------ | :----------------------------------- | :--------------------------- | :------------------------------- |
| **Codex**       | `codex`       | 完整插件（CLI）                      | `~/.agents/skills`（共享池） | `~/.codex/AGENTS.md`             |
| **Claude Code** | `claude`      | 完整插件（CLI）                      | `~/.claude/skills`           | `~/.claude/CLAUDE.md`            |
| **Cursor**      | `cursor`      | 完整插件（本地目录）                 | `~/.agents/skills`（共享池） | `~/.cursor/rules/agentweave.mdc` |
| **Antigravity** | `antigravity` | 完整插件（本地目录）                 | `~/.gemini/config/skills`    | `~/.gemini/GEMINI.md`            |
| **Pi**          | `pi`          | 部分插件（Skills 本地包 + 拆包 MCP） | `~/.agents/skills`（共享池） | `~/.pi/agent/AGENTS.md`          |

其他平台可通过纯 TypeScript 适配器（`defineAdapter`）扩展，参考 [`examples/opencode-adapter/adapter.ts`](examples/opencode-adapter/adapter.ts)，并通过 `agentweave adapter add <npm包或本地路径>` 接入。

---

## 本地开发与自举验证

仓库使用 pnpm workspace（需 Node.js 22.18+ / 24.11+ / 26+）：

```sh
pnpm install        # 安装依赖
pnpm dev            # 同时启动 Web 开发服（:5173）与本地接口（:10107）
pnpm build          # 构建 core / install / cli / web
pnpm build:plugin   # 直接用本仓库 core 源码自举构建并打包 dist/agentweave-dist.tar.gz
pnpm install:plugin -- --all --dry-run  # 直接用本仓库 install 源码预览安装刚打好的自举包
pnpm typecheck      # 全仓类型检查
pnpm lint           # ESLint 检查
pnpm test           # Vitest 全量测试（含自举构建与沙盒安装/卸载验证）
pnpm pack:all       # 打包三个公开 npm 包到 dist/
```

每次通过 Release Please 发布新版本时，CI 会自动运行 `agentweave-core build --pack` 生成最新的 `agentweave-dist.tar.gz` 并上传到对应的 GitHub Release，确保 `npx @agentweave/install bosens-China/AgentWeave --all` 始终可用。

更多产品边界与设计决策见 [docs/PRD.md](docs/PRD.md)。
