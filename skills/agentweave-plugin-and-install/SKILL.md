---
name: agentweave-plugin-and-install
description: Author, configure, build, extend, and globally install cross-platform AI coding agent plugins using `@agentweave/core` (`agentweave-core build`, `defineConfig`, `defineAdapter`) and the standalone zero-dependency installer CLI (`npx @agentweave/install` / `agentweave-install`). Trigger whenever a user or AI agent wants to create a cross-platform plugin repo (`agentweave/`), configure `agentweave.config.ts`, write a pure-TypeScript platform adapter plugin, build multi-platform packages with `agentweave-build.json`, or install built packages globally to Codex, Claude Code, Cursor, Antigravity, or custom platforms (e.g. Pi, OpenCode) via `npx @agentweave/install`.
---

# AgentWeave 插件开发、构建与安装器 CLI 指南

这套工具链把**跨平台插件的「写一次 → 编多端 → 一键全局安装」**拆成两个职责清晰的包：

```text
标准源码 agentweave/ + agentweave.config.ts
        │
        ▼  开发 / CI 阶段：@agentweave/core（agentweave-core build）
构建产物 dist/<target>/<plugin>/ + 自描述安装清单 dist/agentweave-build.json
        │
        ▼  用户终端阶段：npx @agentweave/install <repo|dir> [-t ...] [--all]
本机用户级全局目录（Codex / Claude Code / Cursor / Antigravity / 第三方平台）
```

> **核心边界（先记住，避免踩坑）**：
>
> 1. **只做全局安装（用户主目录 `~` 下）**：不支持安装到具体业务项目目录，且安装器会强制拦截越出 `~` 的路径穿越和符号链接。
> 2. **严格消费构建产物**：`npx @agentweave/install` 是零运行时依赖的极简包，**只认 `agentweave-build.json`**；目标仓库如果没有 Core 构建产物，会直接报错中止，不会现编源码。
> 3. **所有插件与配置统一用纯 TypeScript**：`agentweave.config.ts` 与平台适配器均使用 TypeScript（`defineConfig` / `defineAdapter`），运行时通过 `jiti` 直接加载 `.ts`，**不要求把 npm 插件包预编译成 JS**，也不再使用 `adapter.json`。

---

## 1. 标准插件源码目录（`agentweave/`）

仓库固定把跨平台插件源码放在 `agentweave/` 目录下（支持单插件和 Monorepo 多插件）：

```text
my-plugin-repo/
├── agentweave.config.ts          # 可选，类 Vite 配置文件（defineConfig）
└── agentweave/                   # 单插件固定目录（多插件用 agentweave/<name>/ 或 packages/<pkg>/agentweave/）
    ├── plugin.json               # 插件元信息（name、version、description、author、homepage 等）
    ├── skills/                   # 通用 Skills（按 Agent Skills 规范）
    │   └── code-review/
    │       ├── SKILL.md
    │       └── scripts/check.sh  # 可执行权限无损保留
    ├── mcp.json                  # 中立标准 MCP 定义（见下方格式）
    ├── agents/                   # 子智能体定义（*.md，自动轻量转换到支持平台）
    │   └── reviewer.md
    ├── rules/                    # 常驻规则（*.md → Cursor .mdc / Antigravity AGENTS.md）
    │   └── style.md
    ├── .claude/                  # Claude Code 专属私货（Hooks 等，编译时原样叠加到根目录）
    │   └── hooks/hooks.json
    ├── .codex/                   # Codex 专属私货
    ├── .cursor/                  # Cursor 专属私货
    ├── .antigravity/             # Antigravity 专属私货
    └── .<customTarget>/          # 任意外部平台插件声明的私货目录
```

### 中立标准 `agentweave/mcp.json` 格式

以 MCP `2026-07-28` 的 `stdio` 与 `streamable-http` 为基准，兼容旧版 `sse`，构建时自动转换成各平台的目标格式（文件名、字段、路径变量自动映射）：

```json
{
  "mcpServers": {
    "local-helper": {
      "command": "node",
      "args": ["${PLUGIN_ROOT}/scripts/server.mjs"],
      "env": { "API_KEY": "${MY_API_KEY}" },
      "envVars": ["MY_API_KEY"]
    },
    "remote-docs": {
      "type": "streamable-http",
      "url": "https://docs.example.com/mcp",
      "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" },
      "enabled": true,
      "options": {
        "codex": { "startup_timeout_sec": 30 }
      }
    }
  }
}
```

---

## 2. 配置与构建（`@agentweave/core`）

### `agentweave.config.ts`

```ts
import { defineConfig } from '@agentweave/core'
// import piAdapter from '@agentweave/adapter-pi' // 或本地纯 TS 适配器 ./adapters/pi.ts

export default defineConfig({
  outDir: 'dist', // 默认 dist
  targets: ['codex', 'claude', 'cursor', 'antigravity'], // 可额外加入自定义平台 ID
  marketplace: {
    // 可选：一并生成 Codex/Claude/Cursor 市场清单
    enabled: true,
    name: 'my-marketplace',
    category: 'Productivity',
  },
  copy: [
    // 可选：附带复制到成品包的文件
    'LICENSE',
    { from: 'README.md', to: 'README.md' },
    {
      from: 'scripts/server.mjs',
      to: 'scripts/server.mjs',
      targets: ['codex', 'claude'],
    },
  ],
  // adapters: [piAdapter],                          // 引入第三方平台构建插件（含声明式安装计划）
})
```

### 构建命令

```sh
# 方式 A：独立 Core CLI（推荐在插件仓库与 CI 中使用）
npx @agentweave/core build [DIR] [--out DIR] [-t AGENT ...] [--marketplace] [--json]
# 或安装为 devDependency 后使用：
agentweave-core build . --out dist --marketplace

# 方式 B：通过管理型 CLI 构建（会自动加载中央仓库已接入的外部平台插件）
agentweave build . --out dist --marketplace
```

构建完成后会在 `dist/` 生成：

- `dist/<targetId>/<pluginName>/`：各平台可直接使用的成品包
- `dist/agentweave-build.json`（v2 自描述安装清单）：包含每个平台产物的路径、检测命令/路径与**声明式安装步骤**（`native-cli`、`copy-dir`、`copy-skills`、`merge-json`、`register-json-array`）

---

## 3. 独立安装器 CLI（`npx @agentweave/install`）

用户或 AI 在任意终端无需克隆配置、无需安装 `@agentweave/core` 或第三方适配器，直接运行即可安装成品包到全局目录：

```sh
npx @agentweave/install <仓库地址或构建目录> [选项]
```

### 参数速查

| 参数                   | 说明                                                                                        |
| :--------------------- | :------------------------------------------------------------------------------------------ |
| `<source>`             | 必填。支持 `owner/repo` 简写、公开 Git HTTPS/SSH 地址、或本地构建目录（如 `./dist` 或 `.`） |
| `-t, --target <AGENT>` | 指定目标平台（可重复传 `-t codex -t cursor` 或逗号分隔 `-t codex,cursor`）                  |
| `--all`                | 安装到本机**全部已检测到且支持声明式安装**的构建目标                                        |
| `-p, --plugin <NAME>`  | 多插件仓库构建产物中，仅安装指定插件（可重复传入）                                          |
| `--dir <SUBDIR>`       | 指定构建产物所在子目录（默认自动识别仓库根目录或 `dist/`）                                  |
| `--ref <REF>`          | 远程仓库分支、标签或提交（如 `--ref v1.2.0`）                                               |
| `--dry-run`            | 仅预览将执行的全局安装步骤与目标路径，**不写入磁盘**                                        |
| `-y, --yes`            | 非交互跳过确认直接写入（AI Agent / 脚本 / CI 必传）                                         |
| `--json`               | 输出结构化 JSON 结果，便于程序或 AI 解析                                                    |

### 常见终端用法一览

```sh
# 1. 从 GitHub 仓库安装到 1 个或多个内置平台（自动浅克隆到临时目录，结束后清理）
npx @agentweave/install owner/my-plugin -t cursor -t antigravity -y

# 2. 一次性安装到本机所有已检测到的支持平台（先预览再安装）
npx @agentweave/install https://github.com/owner/my-plugin --all --dry-run --json
npx @agentweave/install https://github.com/owner/my-plugin --all -y

# 3. 安装指定分支/标签或非默认构建目录
npx @agentweave/install owner/my-plugin --ref v2.0.0 --dir build-out -t codex,cursor -y

# 4. 本地验证刚构建好的产物（包括 Pi、OpenCode 等未内置于安装器的第三方平台）
npx @agentweave/install ./dist -t pi -t opencode --dry-run --json
npx @agentweave/install ./dist -t pi -t opencode -y

# 5. Monorepo 多插件产物，只装其中 1 个插件
npx @agentweave/install owner/plugins-monorepo -p review-kit -t cursor -y
```

---

## 4. 场景速选与详细参考

需要完整可复制的代码模板、纯 TS 外部平台适配器三档实现、CI 自动构建发布流水线和排错清单时，请阅读：[references/scenarios.md](./references/scenarios.md)。

| 场景                                                                                                      | 跳转章节（`references/scenarios.md`） |
| :-------------------------------------------------------------------------------------------------------- | :------------------------------------ |
| 场景 1：从零创建单插件仓库 → 构建 → 本地试装 → 全局安装                                                   | `场景 1`                              |
| 场景 2：Monorepo 多插件目录组织、构建与 `-p` 按需安装                                                     | `场景 2`                              |
| 场景 3：远程 Git 仓库分发与 AI Agent 非交互 `--dry-run --json` 流程                                       | `场景 3`                              |
| 场景 4：编写纯 TypeScript 外部平台插件（`full` / `partial` / `none` + `buildInstallPlan` + npm 发布规范） | `场景 4`                              |
| 场景 5：GitHub Actions CI 自动构建并发布可被 `npx @agentweave/install` 消费的产物                         | `场景 5`                              |
| 场景 6：常见报错与边界排查（缺 `agentweave-build.json`、路径穿越、MCP 转换、未声明安装计划）              | `场景 6`                              |
