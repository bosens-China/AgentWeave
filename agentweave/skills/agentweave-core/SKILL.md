---
name: agentweave-core
description: Author, configure, build, extend, and globally install cross-platform AI coding agent plugins using `@agentweave/core` (`agentweave-core build`, `defineConfig`, `defineAdapter`, `ADAPTER_API_VERSION`) and the standalone zero-dependency installer CLI (`npx @agentweave/install` / `agentweave-install`). Trigger whenever an AI agent or user wants to author a cross-platform plugin repo (`agentweave/`), write `plugin.json` / `mcp.json` / `rules/` / `agents/` / platform overlays, configure `agentweave.config.ts`, write a community platform adapter plugin, build multi-platform packages with `agentweave-build.json`, or install built packages globally via `npx @agentweave/install`.
---

# AgentWeave Core 插件编写、构建与安装指南（Agent 专用）

本指南面向 **AI Agent 与插件作者**，规范如何使用 `@agentweave/core` 编写「写一次、编多端」的跨平台插件源码与社区平台适配器，并通过 `@agentweave/install` 将构建产物一键安装到用户全局目录。

```text
标准插件源码 agentweave/ + agentweave.config.ts
        │
        ▼  开发 / CI 阶段：@agentweave/core（npx @agentweave/core build / agentweave-core build）
各平台成品包 <target>/<plugin>/ + 自描述安装清单 agentweave-build.json（v2 + installApiVersion: 1）
        │
        ▼  终端用户阶段：npx @agentweave/install <repo|dir> [-t ...] [--all]
本机用户级全局目录（Codex / Claude Code / Cursor / Antigravity / 支持插件包的社区平台）
```

> **技能边界与核心契约（动手前必读）**：
>
> 1. **职责划分**：本 Skill（`agentweave-core`）负责**插件源码编写、适配器开发、Core 构建与独立安装**；日常管理本机中央仓库、扫描导入、Web UI 对标操作与跨平台同步请使用 `agentweave-cli` Skill。
> 2. **`@agentweave/install` 的明确边界**：仅安装具备独立/部分插件包机制的平台（`pluginSupport: 'full' | 'partial'`，如 Codex / Claude Code / Cursor / Antigravity / Pi），确保覆盖升级零残留。不支持独立插件包的平台（`pluginSupport: 'none'`，如 OpenCode）构建清单会显式标记 `method: "unsupported"` / `supported: false`，统一交由 `@agentweave/cli` 管理端（Web/CLI）按需同步分发。
> 3. **严格消费构建产物与协议校验**：`@agentweave/install` 零运行时依赖，**只认 `agentweave-build.json`**，并在执行前校验 `version`、`installApiVersion` 与每个步骤类型；遇到不兼容的新版清单时直接报错并提示升级 `npx @agentweave/install@latest`。
> 4. **社区适配器版本契约 & TS/JS 双支持**：社区适配器可通过纯 TS（`jiti` 加载）或预编译 `.js`/`.mjs` npm 包分发，推荐在 `defineAdapter({ apiVersion: ADAPTER_API_VERSION, ... })` 及 `package.json`（`peerDependencies["@agentweave/core"]` + `agentweave.adapterApi`）声明兼容版本。

---

## 1. 标准插件源码目录（`agentweave/`）

仓库固定将跨平台插件源码放在 `agentweave/` 目录下（支持单插件和 Monorepo 多插件）：

```text
my-plugin-repo/
├── agentweave.config.ts          # 可选，类 Vite 配置文件（defineConfig）
└── agentweave/                   # 单插件固定目录（多插件用 agentweave/<name>/ 或 packages/<pkg>/agentweave/）
    ├── plugin.json               # 插件元信息（name、version、description、author、homepage、license、keywords 等）
    ├── skills/                   # 通用 Skills（遵循 Agent Skills 规范）
    │   └── code-review/
    │       ├── SKILL.md
    │       └── scripts/check.sh  # 可执行权限无损保留
    ├── mcp.json                  # 中立标准 MCP 定义（见下方规范）
    ├── agents/                   # 子智能体定义（*.md，自动转换到支持平台）
    │   └── reviewer.md
    ├── rules/                    # 单层常驻规则（仅 *.md；支持 <!-- agentweave:cursor ... --> 注释指令；不支持原生规则的平台默认降级写入全局规则区块）
    │   └── style.md
    ├── .claude/                  # Claude Code 专属私货（Hooks 等，编译时原样叠加到根目录）
    │   └── hooks/hooks.json
    ├── .codex/                   # Codex 专属私货
    ├── .cursor/                  # Cursor 专属私货
    ├── .antigravity/             # Antigravity 专属私货
    └── .<customTarget>/          # 任意外部平台适配器声明的私货目录
```

### 编写 `plugin.json` 要点

```json
{
  "name": "my-team-kit",
  "version": "1.0.0",
  "description": "团队代码审查与工程规范插件",
  "author": { "name": "team" },
  "homepage": "https://github.com/owner/my-team-kit",
  "license": "MIT",
  "keywords": ["review", "workflow"]
}
```

- `name` 使用小写字母、数字和连字符（kebab-case）。
- 编译到 Antigravity 时自动保留官方 v1 schema 字段（`$schema`、`name`、`version`、`description`、`author`、`license`、`keywords`、`skills`、`extensions` 等）。

### 编写中立 `agentweave/mcp.json`

以 MCP `2026-07-28` 的 `stdio` 与 `streamable-http` 为基准，兼容旧版 `sse`，构建时自动转换目标平台文件名、字段名与变量占位符：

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

- 插件内部脚本路径统一用 `${PLUGIN_ROOT}/...`，敏感密钥统一用 `${ENV_NAME}` + `envVars`，严禁硬编码明文密钥。

### 编写 `agentweave/rules/*.md`

- 约定目录严格守门：`rules/` 仅认**单层 `*.md`**（`agents/` 仅认单层 `*.md`，`skills/` 仅认含 `SKILL.md` 的技能目录）；目录内混入子目录、`.mdc` 或其他非规范文件时，扫描阶段输出警告并忽略，不会写入 `assets` 或平台产物。
- 如需为 **Cursor** 声明 `.mdc` 专属元数据（`description`、`globs`、`alwaysApply`），在标准 `.md` 中写入平台注释指令即可，其他平台会自动剥离该注释：

```markdown
<!-- agentweave:cursor
description: TypeScript 编码规范
globs: "**/*.ts"
alwaysApply: false
-->

正文规则内容……
```

- 构建到 **Cursor** 时：`rules/<name>.md` 自动转为 `rules/<name>.mdc`（未声明 `alwaysApply` 时默认补 `alwaysApply: true`），反向提取也能无损还原回标准 `rules/<name>.md`。
- 构建到 **Antigravity** 时：`rules/*.md` 剥离注释与 frontmatter 后合并为 `rules/AGENTS.md`。
- 构建到不支持原生插件规则的平台（**Codex / Claude Code / Pi**）：
  - 当插件同时包含 `skills/`、`mcp.json` 等宿主组件且 `rules` 降级开启（默认开启）时，插件包本体不含 `rules/`，构建清单自动追加 `upsert-instruction-block` 步骤，安装时以 `<!-- agentweave:<pluginName>:start --> ... <!-- agentweave:<pluginName>:end -->` 写入目标全局规则文件（单文件直接写正文，多文件按 `## 文件名.md` 拼接）。
  - 仅含 `rules/` 的纯规则插件在不支持空包的平台上直接跳过不报错，不单独写入规则区块。

---

## 2. 配置与构建（`@agentweave/core`）

### `agentweave.config.ts`

```ts
import { defineConfig } from '@agentweave/core'
// import myAdapter from './adapters/my-agent.ts' // 或第三方 npm 适配器

export default defineConfig({
  outDir: '.', // 默认 '.'（同时默认生成 Codex/Claude/Cursor marketplace 清单）；设为 'dist' 时默认关闭 marketplace 以保持根目录干净
  targets: ['codex', 'claude', 'cursor', 'antigravity'], // 也可直接加入内置适配器 'pi' 或自定义平台 ID
  rules: {
    // 默认开启：不支持原生插件 rules 的平台（如 Codex/Claude/Pi）自动降级写入全局规则区块；设为 false 可关闭
    fallbackToInstructions: true,
  },
  marketplace: {
    // 可选：显式控制 marketplace 清单
    enabled: true,
    name: 'my-marketplace',
    category: 'Productivity',
    location: 'outDir', // 默认随 outDir；当 outDir 为 'dist' 且开启 marketplace 时可设为 'root' 放回仓库根目录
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
  exclude: ['**/*.test.ts'], // 可选：按 glob 排除文件（skills/*/agents/openai.yaml 自动仅保留在 codex）
  // adapters: [piAdapter],
})
```

### 构建命令

```sh
# 方式 A：独立 Core CLI（推荐在插件仓库与 CI 中使用）
npx @agentweave/core build [DIR] [--out DIR] [-t AGENT ...] [--version VER] [--marketplace|--no-marketplace] [--pack [--pack-out FILE]] [--json]
# 独立打包已有构建目录为 Release 归档（默认 ./agentweave-dist.tar.gz）：
npx @agentweave/core pack [BUILD_DIR] [--out FILE] [--json]
# 或安装为 devDependency 后运行：
agentweave-core build . --out dist --pack

# 方式 B：通过 @agentweave/cli 构建（会自动合并本机中央仓库已接入的外部适配器）
agentweave build . --out dist --plugin-version 1.0.0 --pack
agentweave pack ./dist --out ./agentweave-dist.tar.gz
```

构建产物：

- `<outDir>/<targetId>/<pluginName>/`：各平台可直接消费的成品包；
- `<outDir>/agentweave-build.json`（`version: 2`，`installApiVersion: 1`）：包含每个平台的产物目录、检测命令/路径与**声明式安装步骤**（`native-cli`、`copy-dir`、`copy-skills`、`merge-json`、`register-json-array`、`upsert-instruction-block`）；
- `agentweave-dist.tar.gz`（可选，`--pack` 或 `pack` 生成）：平铺 `outDir` 内容的 POSIX `.tar.gz` Release 归档（保留 `+x` 权限，拒绝符号链接，适合 GitHub Releases 分发）。

---

## 3. 编写社区平台适配器（`defineAdapter`）

无论是用于 `@agentweave/core` 编译，还是接入 `@agentweave/cli` 管理端同步，都统一使用 `defineAdapter(...)`：

```ts
import { ADAPTER_API_VERSION, defineAdapter } from '@agentweave/core'

export default defineAdapter({
  apiVersion: ADAPTER_API_VERSION, // 当前为 1，构建与加载阶段自动校验兼容性
  id: 'myagent',
  name: 'MyAgent',
  root: '~/.myagent',
  pluginSupport: 'full', // 'full' | 'partial' | 'none'
  instructions: '~/.myagent/AGENTS.md',
  mcp: {
    path: '~/.myagent/mcp.json',
    key: 'mcpServers',
    format: 'jsonc',
    variant: 'standard',
  },
  pluginSpec: {
    installDir: '~/.myagent/plugins',
    manifestPath: '.myagent-plugin/plugin.json',
    mcpPath: 'mcp.json',
    mcpVariant: 'standard',
    supportsAgents: true,
    rulesFormat: 'antigravity',
  },
  detectCommands: ['myagent'],
  detectPaths: ['~/.myagent'],
})
```

- **`pluginSupport: 'full'`**（声明 `pluginSpec`）：零代码自动编译 + 生成 `copy-dir` 安装步骤，`npx @agentweave/install` 开箱即用。
- **`pluginSupport: 'partial'`**（如 Pi）：自定义 `compile` + `buildInstallPlan`（声明 `copy-dir` + `register-json-array` 等步骤）支持 `@agentweave/install`，同时可实现 `readPlugins` / `planPlugins` 参与 `@agentweave/cli` 同步。
- **`pluginSupport: 'none'`**（如 OpenCode）：仅声明 `skills` / `mcp` / `instructions`，由 `@agentweave/cli` 管理端进行散装同步；`@agentweave/install` 不会直接向无插件包平台散装写入。

---

## 4. 独立安装器 CLI（`npx @agentweave/install`）

用户或 AI 在任意终端无需安装 `@agentweave/core` 或第三方适配器，即可消费构建产物完成全局安装。支持**主分支 / 指定分支 / GitHub Releases** 三种分发模式：

```sh
npx @agentweave/install <仓库地址、构建目录或 .tar.gz 归档> [选项]
npx @agentweave/install uninstall <插件名> [-t AGENT ...] [--all] [--dry-run] [-y] [--json]
```

| 参数                   | 说明                                                                                                                |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------ |
| `<source>`             | 必填。支持 `owner/repo` 简写、公开 Git HTTPS/SSH 地址、本地构建目录，以及本地或远程 `.tar.gz` / `.tgz` 归档         |
| `-t, --target <AGENT>` | 指定要安装或卸载的目标平台（可重复 `-t codex -t cursor` 或逗号分隔 `-t codex,cursor`）                              |
| `--all`                | 安装到本机**全部已检测且支持声明式安装**的平台，或从全部已检测到该插件的平台卸载                                    |
| `-p, --plugin <NAME>`  | 多插件构建产物中，仅安装指定插件（可重复传入）                                                                      |
| `--dir <SUBDIR>`       | 指定构建产物所在子目录（默认自动识别根目录或 `dist/`）                                                              |
| `--ref <REF>`          | 远程仓库分支或标签；未传 `--release` 时走 Git 分支/标签，配合 `--release` 时指定 Release 标签（如 `--ref v1.2.0`）  |
| `--release`            | 强制从 GitHub Releases 拉取成品包（优先直链 `agentweave-dist.tar.gz`，找不到再通过 API 匹配 `*.agentweave.tar.gz`） |
| `--asset <FILE>`       | 在 Release 模式下显式指定资产文件名（用于单 Release 含多个产物包的场景）                                            |
| `--dry-run`            | 仅预览将执行的全局安装或卸载步骤与目标路径，**不修改磁盘**                                                          |
| `-y, --yes`            | 非交互跳过确认直接写入（AI Agent / 脚本 / CI 必传）                                                                 |
| `--json`               | 输出结构化 JSON，便于程序或 AI 解析                                                                                 |

> **自动路由规则**：仅传 `owner/repo`（不带 `--ref` 与 `--release`）时，安装器会先免限流试探 GitHub Release 标准直链 `agentweave-dist.tar.gz`，命中则直接解包安装，404 自动回退到 `git clone --depth 1` 主分支。

```sh
# 推荐 AI Agent 两步安全调用：先预览，再安装
npx @agentweave/install owner/my-plugin --all --dry-run --json
npx @agentweave/install owner/my-plugin --all -y --json

# 指定分支（如 orphan dist 分支）或指定 Release 版本
npx @agentweave/install owner/my-plugin --ref dist --all -y
npx @agentweave/install owner/my-plugin --release --ref v1.0.0 --all -y

# 本地验证刚构建好的目录或归档（不污染真实 HOME 可加 HOME=/tmp/test-home）
npx @agentweave/install ./agentweave-dist.tar.gz -t cursor,antigravity --dry-run --json
```

---

## 5. 场景模板与排错手册

需要完整可复制的源码模板、三档平台适配器完整代码（含 npm 包 `package.json` 兼容契约）、GitHub Actions CI 构建流水线及排错清单时，请阅读：[references/scenarios.md](./references/scenarios.md)。

| 场景                                                                                      | 跳转章节（`references/scenarios.md`） |
| :---------------------------------------------------------------------------------------- | :------------------------------------ |
| 场景 1：从零创建单插件仓库 → 构建 → 本地试装 → 全局安装                                   | `场景 1`                              |
| 场景 2：Monorepo 多插件目录组织、构建与 `-p` 按需安装                                     | `场景 2`                              |
| 场景 3：远程 Git 仓库分发与 AI Agent 非交互 `--dry-run --json` 流程                       | `场景 3`                              |
| 场景 4：编写社区平台适配器（`full` / `partial` / `none` + 版本契约 + TS/JS npm 发布规范） | `场景 4`                              |
| 场景 5：GitHub Actions CI 自动构建并校验 `agentweave-build.json`                          | `场景 5`                              |
| 场景 6：常见报错与边界排查                                                                | `场景 6`                              |
