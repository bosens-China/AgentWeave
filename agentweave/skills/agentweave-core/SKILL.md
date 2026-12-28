---
name: agentweave-core
description: Author, configure, compose, build, extend, and globally install cross-platform AI coding agent plugins using `@agentweave/core` (`agentweave-core build`, `agentweave-core update`, `defineConfig`, `defineAdapter`, `ADAPTER_API_VERSION`) and the standalone zero-dependency installer CLI (`npx @agentweave/install` / `agentweave-install`). Trigger whenever an AI agent or user wants to author a cross-platform plugin repo (`agentweave/`), compose multiple standard plugin repos into a unified plugin (`imports` + `agentweave-lock.json`), write `plugin.json` / `mcp.json` / `rules/` / `agents/` / `hooks.json` / platform overlays, configure `agentweave.config.ts`, write a community platform adapter plugin, build multi-platform packages with `agentweave-build.json`, or install built packages globally via `npx @agentweave/install`.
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
> 1. **职责划分与双入口边界**：本 Skill（`agentweave-core`）负责**插件源码编写、适配器开发、Core 构建、官方 GitHub Action 发布与单插件零门槛直装（`@agentweave/install`）**——适合插件作者写进 README 给不建中央仓库的终端用户一键安装/卸载；日常管理本机中央仓库、`inspect` 盘点、确定性 `sync` 同步与 `prune` 清理请使用 `agentweave-cli` Skill。若收到「帮我装这个仓库」请求且探测到本机已启用 `~/AgentWeave/store/` 中央仓库（同时用户未坚持无状态直装），优先切换 `agentweave-cli` 走 `github add` + `sync` 入库分发；若用户明确点名 `npx @agentweave/install` 则提醒其会游离在 `store/` 外（可装后 `import` 收编），用户坚持时照常执行。
> 2. **`@agentweave/install` 的明确边界**：仅安装具备独立/部分插件包机制的平台（`pluginSupport: 'full' | 'partial'`，如 Codex / Claude Code / Cursor / Antigravity / Pi），确保覆盖升级零残留。不支持独立插件包的平台（`pluginSupport: 'none'`，如 OpenCode）构建清单会显式标记 `method: "unsupported"` / `supported: false`，统一交由 `@agentweave/cli` 按需拆包分发。
> 3. **外部标准协议冻结（1.0 Additive-Only）与校验**：外部标准协议（`plugin.json`、`mcp.json`、`hooks.json`、`rules/`、`agents/`、`agentweave-build.json` 与 Release 归档）自 `1.0.0` 起冻结并仅允许向后兼容的增量演进，同时保持对既有 `0.7.x` 下游仓库的兼容。`@agentweave/install` 零运行时依赖，**只认 `agentweave-build.json`**，执行前严格校验 `version`、`installApiVersion` 与步骤类型；遇到更高未知版本时直接报错并提示升级 `npx @agentweave/install@latest`。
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
    ├── agents/                   # 子智能体定义（*.md，支持 model 档位与 readonly 跨平台翻译）
    │   └── reviewer.md
    ├── rules/                    # 单层规则（仅 *.md；支持通用 YAML frontmatter description/globs/alwaysApply 及 <!-- agentweave:cursor ... -->；不支持原生规则的平台默认降级写入全局规则区块）
    │   └── style.md
    ├── hooks.json                # 标准运行期生命周期钩子（SessionStart / UserPromptSubmit / PreToolUse / PostToolUse / Stop，自动编译到 Codex / Claude / Cursor / Antigravity）
    ├── .claude/                  # Claude Code 专属私货（如独有 Hooks，编译时覆盖或叠加到根目录）
    │   └── hooks/hooks.json
    ├── .codex/                   # Codex 专属私货
    ├── .cursor/                  # Cursor 专属私货
    ├── .antigravity/             # Antigravity 专属私货
    ├── .pi/                      # Pi 专属私货（extensions/、prompts/、themes/、package.json）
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
- 可选声明构建期兼容约束：`protocolVersion`（整数，当前冻结基线支持 `1 | 2`）与 `agentweave`（或 `engines.agentweave`，npm SemVer 范围如 `">=1.0.0"`；自 1.0 协议冻结起请勿写 `^0.x` 范围以免升级阻断）；不满足当前 `@agentweave/core` 版本时构建直接报错阻断，编译输出到各目标平台原生清单时自动剥离这两个构建期字段。
- 编译到 **Codex** 时按官方客户端白名单输出 Agent Plugins `1.0.0` schema（读取端兼容 `1.x`），OpenAI 专属展示与 hooks 入口收敛至 `extensions["com.openai"]`，不写入封闭顶层；编译到 **Cursor** 时按白名单仅保留允许字段，自动过滤 Codex 专属 `interface` 与 `extensions`；编译到 **Antigravity** 时自动补齐官方 v1 `$schema` 并保留允许字段（`$schema`、`name`、`version`、`description`、`author`、`license`、`keywords`、`skills`、`extensions` 等）。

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

- 跨平台 MCP 服务名建议使用 `[A-Za-z0-9_-]`（Pi 平台会严格校验并拒绝包含空格或特殊字符的名称）。
- stdio 的 `envVars` 仅用于声明 Codex 沙箱的可选放行白名单（写入 `env_vars`）；Cursor、Claude Code、Antigravity、Pi、OpenCode 等非 Codex stdio 目标默认继承父进程环境变量，构建与同步时不会把 `envVars` 展开进 `env`（显式声明在 `env` 中的映射或改名字段仍会按目标语法转换，Pi 会额外省略同名 `${KEY}` 透传以避免未设置变量触发拒启）。
- 插件内部脚本路径统一用 `${PLUGIN_ROOT}/...`（构建时自动映射为 Claude `${CLAUDE_PLUGIN_ROOT}`、Cursor `${CURSOR_PLUGIN_ROOT}`、Codex/Antigravity `${PLUGIN_ROOT}`），持久化数据目录统一用 `${PLUGIN_DATA}`（Claude Code 自动映射为 `${CLAUDE_PLUGIN_DATA}`，不会被误转为环境变量语法）；支持透传 `variables` 用户配置字段；敏感密钥统一用 `${ENV_NAME}` + `envVars`，严禁硬编码明文密钥。
- 把 `${PLUGIN_ROOT}` 当作只读目录。升级时插件代码可能被替换。缓存、索引和用户状态放进宿主提供的 `${PLUGIN_DATA}`，AgentWeave 不创建或清理该目录。Codex、Antigravity 与 Claude Code（自动映射为 `${CLAUDE_PLUGIN_DATA}`）均已原生支持；目标未声明支持（如 Cursor）或拆包分发时，构建和同步会提醒你在脚本中准备备用路径，示例见 [场景手册](references/scenarios.md)。

### 编写 `agentweave/rules/*.md`

- 若多个 Skills 和 MCP 需要按顺序配合，在常驻规则（如 `rules/workflow.md`）里写明触发条件、调用顺序和停止条件。

- 约定目录严格守门：`rules/` 仅认**单层 `*.md`**（`agents/` 仅认单层 `*.md`，`skills/` 仅认含 `SKILL.md` 的技能目录）；目录内混入子目录、`.mdc`、无效 `alwaysApply` 或其他非规范文件时，扫描阶段输出警告并忽略，不会写入 `assets` 或平台产物。
- 推荐使用**跨平台 YAML frontmatter** 声明条件规则元数据（`description`、`globs`、`alwaysApply`），Cursor 与 Antigravity 均可原生消费（同时向下兼容旧版 Cursor 专属 `<!-- agentweave:cursor ... -->` 注释指令）：

```markdown
---
description: TypeScript 编码规范
globs: '**/*.ts, **/*.tsx'
alwaysApply: false
---

正文规则内容……
```

- 构建到 **Cursor** 时：`rules/<name>.md` 自动转为 `rules/<name>.mdc`（未声明 `alwaysApply` 且无 `globs` 时默认补 `alwaysApply: true`）。
- 构建到 **Antigravity** 时：常驻规则合并为 `rules/AGENTS.md`；含 `globs` 或 `alwaysApply: false` 的便携条件规则输出为原生 `rules/<name>.md`（`trigger: glob | model_decision | manual`），并支持与 Cursor 双向无损还原。
- 构建到不支持原生插件规则的平台（**Codex / Claude Code / Pi**）：
  - 当插件同时包含 `skills/`、`mcp.json` 等宿主组件且 `rules` 降级开启（默认开启）时，插件包本体不含 `rules/`，独立安装器（`upsert-instruction-block`）与管理端 CLI 同步均会自动以 `<!-- agentweave:<pluginName>:start --> ... <!-- agentweave:<pluginName>:end -->` 写入目标全局规则文件（含 `globs` 范围标注；单文件直接写正文，多文件按 `## 文件名.md` 拼接），规则移除或卸载时自动清理。
  - 仅含 `rules/` 的纯规则插件在不支持空包的平台上直接跳过不报错，不单独写入规则区块。
  - 如需关闭全局规则写入，请在配置对象中直接写 `rules: false` 或 `rules: { fallbackToInstructions: false }`。管理端导入源码时不会执行配置脚本。规则正文中不要嵌入个人或插件的受管区块标记。

### 编写 `agentweave/agents/*.md` 与 `agentweave/hooks.json`

- **子智能体（`agents/*.md`）**：frontmatter 支持通用字段 `name`、`description`、`model`（`inherit` / `fast` / `balanced` / `powerful` 或具体模型名）与 `readonly: true`，构建时自动翻译为 Claude（`haiku`/`sonnet`/`opus`、`disallowedTools`）、Antigravity（`flash_lite`/`flash`/`pro`、`commandExecutionPolicy: off`、`tools`）、Cursor（保留 `readonly` 与 `model`）及 Codex 受管 `.toml`（写入 `codex-agents/<id>.toml`，由 `copy-files` 安全安装至 `$CODEX_HOME/agents/` 且不覆写用户自建文件）。
- **标准运行期生命周期钩子（`hooks.json`）**：对齐 Agent Plugins 1.1.0 的 5 个通用事件（`SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`Stop`）：

```json
{
  "description": "团队安全护栏",
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "@shell|@file",
        "command": "node",
        "args": ["${PLUGIN_ROOT}/scripts/guard.mjs"],
        "timeout": 15
      }
    ],
    "Stop": [{ "command": "${PLUGIN_ROOT}/scripts/verify.sh" }]
  }
}
```

- 构建时自动编译为 Codex / Claude Code（`hooks/hooks.json`）、Cursor（`hooks/hooks.json`，事件名转为 `sessionStart`/`beforeSubmitPrompt`/`preToolUse`/`postToolUse`/`stop` 并替换为 `${CURSOR_PLUGIN_ROOT}`）与 Antigravity（`hooks.json`，`UserPromptSubmit` 映射为 `PreInvocation`，路径转为 `./` 相对路径）；若平台私货目录（如 `.claude/hooks/hooks.json`）存在同名文件，则私货优先覆盖。Pi 保持有限支持，不强行合成声明式 `hooks.json`（如需拦截请放入 `.pi/extensions/`）。
- 工具事件可用 `@shell`（命令）、`@file`（修改文件）、`@read`（读取）、`@mcp`（MCP 调用）和 `@web`（网络工具）。别名单独占一个顶层分支，如 `@shell|MyCustomTool`；普通正则如 `Bash|Write` 保持原样，也可在单条处理器中通过 `options.<targetId>.matcher` 按平台单独覆盖。只有宿主实际发送的事件才会触发脚本，例如 [Codex 托管的网页搜索](https://learn.chatgpt.com/docs/hooks) 不发送本地工具事件。映射由适配器提供，缺少任一映射或目标格式不支持 `matcher` 时，整个处理器对所有工具触发，请按警告在脚本中检查 `tool_name`。
- 跨平台迁移时，子智能体的多行描述可用 YAML 的 `|` 或 `>`，无法转换的复杂结构保留原文；需要共享的钩子脚本请使用 `${PLUGIN_ROOT}/scripts/...` 并保留执行权限，平台独有事件或复杂匹配条件可放入对应 `.<target>/` 私货目录。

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
  // 可选：单层扁平聚合多个独立标准协议仓库或存量纯 Skills 仓库（支持 npm SemVer、include 白名单与 exclude 剔除）
  // imports: [
  //   'owner/skill-repo@^1.2.0',
  //   { source: 'owner/monorepo-skills', tagPrefix: 'vite-v', version: '^4.0.0', include: { skills: ['my-skill'] } },
  //   { source: 'owner/mcp-repo@1.x', exclude: { rules: ['standalone'] } },
  // ],
  // prepare: 'pnpm run bundle:mcp', // 可选：本地源码目录构建前执行的自构建命令
  // adapters: [piAdapter],
})
```

### 多仓库构建期聚合（`imports`）要点

- **单层扁平聚合、纯 Skills 仓直吸与版本对齐**：子仓库既可按标准 `agentweave/` 插件维护，也可保持存量纯 Skills 仓库结构（无 `plugin.json` 时自动按根 `SKILL.md` → `skills/`、`.agents/skills/`、`.claude/skills/` 等优先容器目录及 `skills.sh.json` → 5 层有界兜底递归发现技能，不耦合读取 `skills-lock.json`，也不混入业务工程文件）。聚合仓通过 `imports` 扁平声明上游（支持精确版本 `1.2.3`、SemVer 范围 `^1.2.0` / `~1.2.0`、主版本号 `1` / `1.x`、Monorepo 子包标签前缀 `tagPrefix: 'vite-v'`、`#ref` 或本地路径 `../repo`），不做子仓嵌套传递依赖。
- **双通道免限流拉取、锁文件与缓存**：构建器优先免限流直拉匹配版本 Tag 的 GitHub Release `agentweave-dist.tar.gz`（内置 `.agentweave-source/<plugin>/` 预构建标准快照层，聚合仓无需跨语言代管子仓的 `pnpm` / `npm` / `Python` 依赖安装），未发布 Release 时回退走原生 Git 按需提取目标目录（指定 `include.skills` 白名单时仅下载匹配的技能文件）。首次解析写入 `agentweave-lock.json` 并在 `~/.agentweave/cache/imports/`（支持 `AGENTWEAVE_CACHE_DIR` 覆盖）按不可变摘要缓存，锁文件未变时二次构建零网络请求。
- **白名单挑选、黑名单剔除、隔离与顶层编排**：支持 `include` 严格白名单（仅导入显式列出的组件类别与 ID，ID 不存在时直接报错）与 `exclude` 黑名单剔除（`skills` / `mcps` / `rules` / `agents` / `hooks`）；两个上游源出现未处理的同名组件 ID 默认报错；上游根级脚本与模块隔离至 `_modules/<namespace>/`，自动全字段重写 `mcp.json`（`command`、`args`、`env`、`options.<target>.cwd`）与 `hooks.json` 中的 `${PLUGIN_ROOT}` / `./` 路径，并将 `${PLUGIN_DATA}` 隔离至 `${PLUGIN_DATA}/<namespace>`；聚合仓顶层 `agentweave/` 的规则置顶统筹并可显式覆盖同名组件。本地跨仓联调支持不入库的 `agentweave.local.ts`（`{ overrides: { 'owner/repo': '../repo' } }`）或 CLI `--override owner/repo=../repo`。

### 构建与更新命令

```sh
# 方式 A：独立 Core CLI（推荐在插件仓库与 CI 中使用）
npx @agentweave/core build [DIR] [--out DIR] [-t AGENT ...] [--version VER] [--update] [--override SRC=PATH ...] [--marketplace|--no-marketplace] [--pack [--pack-out FILE]] [--json]
# 刷新远程聚合 imports 并更新锁文件 agentweave-lock.json（可指定单个或多个上游源）：
npx @agentweave/core update [DIR] [SOURCE ...] [--source SRC ...] [--override SRC=PATH ...] [--json]
# 独立打包已有构建目录为 Release 归档（默认 ./agentweave-dist.tar.gz）：
npx @agentweave/core pack [BUILD_DIR] [--out FILE] [--json]
# 或安装为 devDependency 后运行：
agentweave-core build . --out dist --pack

# 方式 B：通过 @agentweave/cli 构建与更新（会自动合并本机中央仓库已接入的外部适配器）
agentweave build . --out dist --plugin-version 1.0.0 [--update] [--override SRC=PATH ...] --pack
agentweave update [DIR] [SOURCE ...]
agentweave pack ./dist --out ./agentweave-dist.tar.gz
```

构建产物：

- `<outDir>/<targetId>/<pluginName>/`：各平台可直接消费的成品包；
- `<outDir>/agentweave-build.json`（本地目录为 `version: 2`，去重归档内为 `version: 3`，`installApiVersion: 1`）：包含每个平台的产物目录、检测命令/路径与**声明式安装步骤**（`native-cli`、`copy-dir`、`copy-files`、`copy-skills`、`merge-json`、`register-json-array`、`upsert-instruction-block`）；
- `agentweave-dist.tar.gz`（可选，`--pack` 或 `pack` 生成）：打包 `outDir` 内容并附带 `.agentweave-source/<pluginName>/` 预构建标准快照层的 POSIX `.tar.gz` Release 归档（默认按 SHA-256 将跨平台与快照间的重复文件内容去重存入 `.agentweave-blobs/<sha256>` + `.agentweave-archive.json`，大幅降低下载体积；保留 `+x` 权限，拒绝符号链接，既供 `@agentweave/install` 按需展开直装，也供上游聚合仓与 `@agentweave/cli` 免重编消费）。

### 官方 Composite GitHub Action 发布（`actions/release/action.yml`）

在 GitHub 仓库发版时，推荐使用官方 Composite Action（`bosens-China/AgentWeave/actions/release@v1`）自动完成 Node.js 环境初始化、`npx @agentweave/core build --pack` 与 `gh release upload --clobber`（全部输入均通过环境变量传递，完整参数与输出见 [场景手册 场景 5](./references/scenarios.md)）：

```yaml
permissions:
  contents: write

steps:
  - uses: actions/checkout@v4
  - uses: bosens-China/AgentWeave/actions/release@v1
    with:
      core-version: '1'
      create-release: 'true'
```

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
    supportsPluginData: true, // 仅在宿主提供 ${PLUGIN_DATA} 时开启
    supportsAgents: true,
    rulesFormat: 'antigravity',
    hooksFormat: 'portable', // 'none' | 'codex' | 'claude' | 'cursor' | 'antigravity' | 'portable'
    // 支持 matcher 的格式可声明 hookToolAliases: { shell: 'Run', file: 'Write|Edit' }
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

多目标安装结束后，先检查退出码和 `--json` 返回的 `results`、`failures`、`skillConflicts` 与 `cleanupPending`。交互终端下会自动展示零依赖原生步骤进度（非 TTY 降级为逐行日志，`--json` 全程静默以保证纯 JSON 输出）。非 `--dry-run` 安装、升级或卸载成功后，安装器会自动清理 `~/.agentweave/distribution/<target>.json` 及 `.pending` 中陈旧的同名插件账本记录，避免与管理端产生幽灵路径冲突。若目标平台的散装技能目录存在与插件内同名的 Skill，安装器绝不删除原文件，而是在 `warnings` 与 `skillConflicts` 中标出遮蔽路径、内容差异与外部软链接供用户自行决定。失败时逐项报告平台、插件和原因，仅重试失败的目标。重复安装会比较目录文件和执行位（忽略未随产物交付的 `.DS_Store`、`__pycache__`），版本号相同也可能需要更新；Windows 下若目录正被宿主监听占用（`EPERM`/`EBUSY`），安装器会自动回退为可回滚的原地增量文件同步（无需关闭 Agent），并提示当前会话可能需要重新加载；若遗留被占用的旧目录或空目录，会在 `cleanupPending: true` 中标出，可稍后运行 `cleanup` 清理。

用户或 AI 在任意终端无需安装 `@agentweave/core` 或第三方适配器，即可消费构建产物完成全局安装。支持**主分支 / 指定分支 / GitHub Releases** 三种分发模式：

```sh
npx @agentweave/install <仓库地址、构建目录或 .tar.gz 归档> [选项]
npx @agentweave/install uninstall <插件名> [-t AGENT ...] [--all] [--dry-run] [-y] [--json]
npx @agentweave/install cleanup [-t AGENT ...] [-p NAME ...] [--all] [--dry-run] [-y] [--json]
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

安装时，`--all` 和交互输入 `all` 只选择已检测到且支持安装的平台。官方平台按可执行程序或桌面应用识别。仅有配置目录时，如需预置配置，请用 `-t` 明确指定目标。

> **自动路由规则**：仅传 `owner/repo`（不带 `--ref` 与 `--release`）时，安装器会先免限流试探 GitHub Release 标准直链 `agentweave-dist.tar.gz`（遇网络抖动或 5xx/429 自动轻量重试，404 零重试直接回退到 `git clone --depth 1` 主分支）。若回退后的主分支未包含 `agentweave-build.json`：试探阶段因网络异常失败时会直接提示真实拉取原因；若为 404 则补查一次 GitHub Releases API 自动发现自定义 `*.agentweave.tar.gz` 资产。

```sh
# 推荐 AI Agent 两步安全调用：先预览，再安装
npx @agentweave/install owner/my-plugin --all --dry-run --json
npx @agentweave/install owner/my-plugin --all -y --json

# 指定分支（如 orphan dist 分支）或指定 Release 版本
npx @agentweave/install owner/my-plugin --ref dist --all -y
npx @agentweave/install owner/my-plugin --release --ref v1.0.0 --all -y

# 本地验证刚构建好的目录或归档（不污染真实 HOME 可加 HOME=/tmp/test-home）
npx @agentweave/install ./agentweave-dist.tar.gz -t cursor,antigravity --dry-run --json

# 清理已核实的旧版本或临时插件目录残留
npx @agentweave/install cleanup --all --dry-run --json
npx @agentweave/install cleanup --all -y --json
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
| 场景 5：官方 Composite GitHub Action 与 CI 自动构建校验                                   | `场景 5`                              |
| 场景 6：常见报错与边界排查                                                                | `场景 6`                              |
| 场景 7：多仓库标准插件构建期聚合、组件裁剪与本地跨仓联调                                  | `场景 7`                              |
