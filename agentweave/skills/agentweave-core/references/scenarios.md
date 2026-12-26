# AgentWeave Core 插件开发、构建与安装实战手册

本文档面向 AI Agent 与插件作者，提供可直接套用的插件模板、社区平台适配器三档实现、版本契约、CI 构建流水线与排错清单。

---

## 场景 1：从零创建单插件仓库并本地验证安装

适合团队或个人维护一套跨平台插件（同时包含 Skills、MCP、子智能体、常驻规则与平台专属 Hooks）。

### 1.1 初始化目录

```text
my-team-kit/
├── package.json
├── agentweave.config.ts
└── agentweave/
    ├── plugin.json
    ├── skills/
    │   └── pr-review/
    │       └── SKILL.md
    ├── mcp.json
    ├── agents/
    │   └── security-auditor.md
    ├── rules/
    │   └── coding-style.md
    ├── hooks.json
    └── .claude/
        └── hooks/
            └── hooks.json
```

`agentweave/plugin.json`：

```json
{
  "name": "my-team-kit",
  "version": "1.0.0",
  "description": "团队代码审查与安全检查插件",
  "author": { "name": "team" },
  "license": "MIT",
  "keywords": ["code-review", "security"]
}
```

`agentweave/skills/pr-review/SKILL.md`：

```markdown
---
name: pr-review
description: Review pull requests for correctness, edge cases, and test coverage.
---

# PR Review

1. Check logic bugs and boundary conditions.
2. Verify unit tests cover the changed paths.
```

`agentweave/rules/coding-style.md`（支持常驻规则，或通过 YAML frontmatter 声明 `globs` / `alwaysApply` 跨 Cursor 与 Antigravity 条件触发）：

```markdown
---
description: 团队代码风格
alwaysApply: true
---

# 团队代码风格

- 优先复用现有模块，保持改动最小化。
- 提交前完成类型检查与单元测试。
```

`agentweave/hooks.json`（可选，对齐 Agent Plugins 1.1.0 的 5 个通用运行期事件，自动编译到 Codex / Claude / Cursor / Antigravity；平台专属事件可放 `.claude/` 等私货目录覆盖）：

此例在命令执行和文件修改前运行。可加 `|@mcp` 监听 MCP 调用，也可加 `|MyCustomTool` 保留自定义工具。遇到未映射的别名或便携格式不支持筛选时，脚本会收到所有工具的事件。请检查 `tool_name` 再处理。

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "@shell|@file",
        "command": "node",
        "args": ["${PLUGIN_ROOT}/scripts/guard.mjs"],
        "timeout": 15
      }
    ]
  }
}
```

`agentweave.config.ts`：

```ts
import { defineConfig } from '@agentweave/core'

export default defineConfig({
  outDir: 'dist',
  targets: ['codex', 'claude', 'cursor', 'antigravity'],
  marketplace: { enabled: true, name: 'team-marketplace' },
  copy: ['LICENSE'],
})
```

### 1.2 本地构建与预览安装

```sh
# 1. 构建 4 个内置平台的成品包与 dist/agentweave-build.json
npx @agentweave/core build . --json

# 2. 先用独立安装器 dry-run 预览写入的全局路径（不修改硬盘）
npx @agentweave/install ./dist -t cursor -t antigravity --dry-run --json

# 3. 确认无误后执行全局安装
npx @agentweave/install ./dist -t cursor -t antigravity -y
```

官方内置 5 平台的全局落盘行为：

- **Codex**（`native-cli`）：调用本机 `codex` 原生 CLI 安装成品包（写出遵循官方客户端白名单的 Agent Plugins `1.0.0` schema，读取端兼容 `1.x`，OpenAI 专属元数据收敛至 `extensions["com.openai"]`）；即使清单声明了 `$schema`，标准 `agents/*.md` 也会编译为受管 TOML。安装器通过 `copy-files` 写入 `$CODEX_HOME/agents/`，保留用户自建文件。升级和卸载仅清理当前插件的过期 `.toml` 文件，跳过符号链接和 `.toml.bak` 备份。含 `rules/*.md` 且开启降级（默认开启）时，自动以 `<!-- agentweave:<pluginName>:start/end -->` 写入 `~/.codex/AGENTS.md`（或 `AGENTS.override.md`）。
- **Claude Code**（`native-cli`）：调用本机 `claude` 原生 CLI 安装成品包（`${PLUGIN_DATA}` 自动映射至 `${CLAUDE_PLUGIN_DATA}`）；插件含 `rules/*.md` 时默认降级写入 `~/.claude/CLAUDE.md` 规则区块。
- **Cursor**（`package`）：`copy-dir` 复制成品包到 `~/.cursor/plugins/local/<pluginName>`（清单按白名单过滤 Codex 专属 `interface` 与 `extensions` 字段；插件 MCP 输出 `mcp.json` 并兼容读取 `.mcp.json`；子智能体保留 `readonly` 与 `model`；`rules/*.md` 自动转为 `.mdc`，支持通用 YAML frontmatter 及旧版 `<!-- agentweave:cursor ... -->` 注释指令，未声明 `alwaysApply` 且无 `globs` 时默认 `alwaysApply: true`；`hooks.json` 自动编译为 `hooks/hooks.json` 并替换为 `${CURSOR_PLUGIN_ROOT}`）。
- **Antigravity**（`package`）：`copy-dir` 复制成品包到 `{{antigravityRoot}}/plugins/<pluginName>`（自动解析 `~/.gemini/config` 或旧版 `~/.gemini/antigravity`；`plugin.json` 自动附官方 v1 `$schema`，管理端兼容识别并平滑迁移旧版 `.antigravity-plugin/plugin.json`；MCP 透传 `variables`；常驻规则合并为 `rules/AGENTS.md`，含 `globs` 或 `alwaysApply: false` 的便携条件规则输出为原生 `rules/<name>.md`；`hooks.json` 自动转为分组格式并使用相对 `./` 路径）。
- **Pi**（`partial`，显式加入 `targets: [..., 'pi']` 时生效）：有限支持，支持 `PI_CODING_AGENT_DIR` 覆盖默认 `~/.pi/agent`——Skills 及 `.pi/` 下的 `extensions`/`prompts`/`themes` 自动登记进 `package.json` 的 `pi` 字段并打包复制到 `{{piRoot}}/agentweave-packages/<pluginName>`、注册 `settings.json`（原生多平台包自带 `package.json` `pi` 声明且定义了 `files` 字段时，按 `files` 规则裁剪非运行期目录并保留 `package.json` 与 `pi` 声明路径），MCP 按原生 `pi` 变体自动拆包合并到 `{{piRoot}}/mcp.json`（支持 `enabled: false`、拒绝不支持的旧版 SSE、服务名仅允许 `[A-Za-z0-9_-]`，且省略 stdio 的 `envVars` 及同名 `${VAR}` 透传以避免未设置变量触发 Pi 拒启），`rules/*.md` 默认降级写入 `{{piRoot}}/AGENTS.override.md` 或 `AGENTS.md` 规则区块；不强行合成声明式 `hooks.json` 或子智能体。
  - 使用管理端同步到 Pi 时，即使插件没有 Skill，也可以只提供 `.pi/extensions/`。扩展若引用 `../scripts/helper.js`，请将依赖放在 `agentweave/scripts/helper.js`。同步后检查本地包中的脚本和 `package.json` 的 `pi.extensions`，再次预览应无变更。

---

## 场景 2：Monorepo 多插件仓库与按需安装

适合一个仓库维护多个独立插件，一次性构建出统一索引，安装时按插件名筛选。

### 2.1 支持的两种 Monorepo 结构

方式 A（集中放在 `agentweave/` 下）：

```text
plugins-monorepo/
├── agentweave.config.ts
└── agentweave/
    ├── frontend-kit/
    │   ├── plugin.json
    │   └── skills/ui-audit/SKILL.md
    └── backend-kit/
        ├── plugin.json
        └── mcp.json
```

方式 B（各子包内放 `agentweave/`）：

```text
plugins-monorepo/
├── agentweave.config.ts
└── packages/
    ├── frontend-kit/agentweave/plugin.json
    └── backend-kit/agentweave/plugin.json
```

### 2.2 构建与按插件安装

```sh
# 一次性构建所有插件，生成合并后的 dist/agentweave-build.json（plugins 字段列出全部插件名）
npx @agentweave/core build .

# 只安装 frontend-kit 到 Cursor 和 Codex
npx @agentweave/install ./dist -p frontend-kit -t cursor -t codex -y

# 同时安装多个指定插件
npx @agentweave/install owner/plugins-monorepo -p frontend-kit -p backend-kit --all -y
```

---

## 场景 3：远程 Git 仓库分发与 AI Agent 非交互调用

### 3.1 终端用户的标准安装姿势（支持三种分发模式）

```sh
# 1. 自动模式：优先试探 GitHub Release 标准直链 agentweave-dist.tar.gz，404 自动回退主分支 git clone
npx @agentweave/install owner/my-team-kit --all -y

# 2. 指定分支模式（例如独立的无历史 dist 分支）
npx @agentweave/install owner/my-team-kit --ref dist --all -y

# 3. GitHub Releases 模式（最新正式版 / 指定版本 / 多包指定资产）
npx @agentweave/install owner/my-team-kit --release --all -y
npx @agentweave/install owner/my-team-kit --release --ref v1.2.0 --all -y
npx @agentweave/install owner/my-team-kit --release --asset demo-kit.agentweave.tar.gz --all -y

# 4. 本地或任意 HTTPS .tar.gz 归档直装
npx @agentweave/install ./agentweave-dist.tar.gz -t cursor,antigravity --dry-run
npx @agentweave/install https://example.com/releases/agentweave-dist.tar.gz --all -y

# 产物不在根目录或 dist/，而在自定义子目录（如 release/agents）
npx @agentweave/install owner/my-team-kit --dir release/agents -t antigravity -y

# 5. 按插件名卸载（同步清理插件本体与注入的全局规则区块）
npx @agentweave/install uninstall my-team-kit --all --dry-run --json
npx @agentweave/install uninstall my-team-kit --all -y --json
npx @agentweave/install uninstall my-team-kit -t codex,claude -y
```

执行机制：

1. 根据来源自动获取产物到系统临时目录（Release `.tar.gz` 安全解包或 `git clone --depth 1`）。
2. 定位并校验 `agentweave-build.json`（含 `version`、`installApiVersion`、步骤类型白名单与目标目录 `integrity` 哈希）。
3. 按 `install.steps` 依次执行全局安装，所有目标路径强制校验在用户主目录 `~` 内（拦截 `..` 和越权符号链接）；非 `--dry-run` 安装、升级或卸载成功后，同步清理 `~/.agentweave/distribution/<target>.json` 及 `.pending` 中陈旧的对应 `plugin:<name>` 账本记录，避免与管理端产生幽灵路径。
4. 无论成功还是失败，在 `finally` 中自动删除临时目录，不留残留文件。

### 3.2 AI Agent 推荐的两步安全调用模板

```sh
# 第一步：获取安装计划（不改动本机任何文件）
npx @agentweave/install owner/my-team-kit --all --dry-run --json

# 检查返回 JSON 中的 results[].status / steps / destination 路径确认安全
# 第二步：执行安装
npx @agentweave/install owner/my-team-kit --all -y --json
```

---

## 场景 4：编写社区平台适配器（`defineAdapter`）

平台适配器统一用 `defineAdapter(...)` 编写，支持直接以纯 TypeScript（运行时 `jiti` 加载）或预编译 `.js`/`.mjs` npm 包形式发布。

### 4.1 三档插件能力与安装器边界

| 档位     | `pluginSupport` | 适用平台                                                   | 构建 & 安装行为                                                                                                                                                              |
| :------- | :-------------- | :--------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 完整插件 | `'full'`        | 平台原生支持插件目录                                       | 声明 `pluginSpec`，零代码自动编译 + 生成 `copy-dir` 安装步骤，`npx @agentweave/install` 直接支持                                                                             |
| 部分插件 | `'partial'`     | 平台只原生支持部分组件（如 Pi 仅包管理 Skills）            | 自定义 `compile` + `buildInstallPlan` 支持 `@agentweave/install`，配合 `readPlugins` / `planPlugins` 支持 `@agentweave/cli`                                                  |
| 散装平台 | `'none'`        | 平台无独立插件包概念，只认散装 Skills + MCP（如 OpenCode） | 声明 `skills` / `mcp` / `instructions` 供 `@agentweave/cli` 管理端按需同步；构建清单中标记 `supported: false` / `method: "unsupported"`，不走 `@agentweave/install` 散装写入 |

### 4.2 模板 A：零代码完整插件平台（`full` + `pluginSpec`）

```ts
// adapters/myagent.ts
import { ADAPTER_API_VERSION, defineAdapter } from '@agentweave/core'

export default defineAdapter({
  apiVersion: ADAPTER_API_VERSION,
  id: 'myagent',
  name: 'MyAgent',
  root: '~/.myagent',
  pluginSupport: 'full',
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
    rootVariable: '${PLUGIN_ROOT}',
    supportsPluginData: true, // 仅在宿主提供数据目录时开启
    supportsAgents: true,
    rulesFormat: 'antigravity',
    hooksFormat: 'portable', // 'none' | 'codex' | 'claude' | 'cursor' | 'antigravity' | 'portable'
    hooksPath: 'hooks.json',
    // 支持 matcher 的格式可声明 hookToolAliases，如 { shell: 'Run', file: 'Write|Edit' }。
  },
  detectCommands: ['myagent'],
  detectPaths: ['~/.myagent'],
})
```

### 4.3 模板 B：散装平台（`none`，以 OpenCode 为例）

```ts
// adapters/opencode.ts
import { ADAPTER_API_VERSION, defineAdapter } from '@agentweave/core'

export default defineAdapter({
  apiVersion: ADAPTER_API_VERSION,
  id: 'opencode',
  name: 'OpenCode',
  root: '~/.config/opencode',
  pluginSupport: 'none',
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

> 该类平台没有独立插件包概念，通过 `agentweave adapter add ./adapters/opencode.ts` 接入 `@agentweave/cli` 后，即可通过 `agentweave sync` 按需分发 Skills、MCP 与全局规则。

### 4.4 模板 C：自定义编译与声明式安装步骤（`partial`，以 Pi 为例）

当平台需要自定义产物结构或额外登记步骤（例如写入 `~/.pi/agent/settings.json` 的 `packages` 数组），在 `defineAdapter` 中提供 `compile` 和 `buildInstallPlan`：

```ts
import { ADAPTER_API_VERSION, defineAdapter } from '@agentweave/core'

export default defineAdapter({
  apiVersion: ADAPTER_API_VERSION,
  id: 'pi',
  name: 'Pi',
  root: '~/.pi/agent',
  pluginSupport: 'partial',
  detectCommands: ['pi'],
  detectPaths: ['~/.pi/agent'],

  compile(source) {
    // 返回编译后的 { tree: { files, modes }, warnings }
    // 完整参考仓库内 adapters/extended/pi/index.ts
    return {
      tree: {
        files: {
          'package.json': Buffer.from(
            JSON.stringify(
              { name: source.meta.id, pi: { skills: ['./skills'] } },
              null,
              2,
            ),
          ).toString('base64'),
        },
      },
      warnings: [],
    }
  },

  buildInstallPlan({ source }) {
    return {
      method: 'partial',
      root: '~/.pi/agent',
      detectCommands: ['pi'],
      detectPaths: ['~/.pi/agent'],
      supported: true,
      steps: [
        {
          type: 'copy-dir',
          to: `~/.pi/agent/agentweave-packages/${source.meta.id}`,
        },
        {
          type: 'register-json-array',
          path: '~/.pi/agent/settings.json',
          key: 'packages',
          value: `~/.pi/agent/agentweave-packages/${source.meta.id}`,
        },
      ],
    }
  },
})
```

### 4.5 在 Core 构建中接入自定义适配器

```ts
// agentweave.config.ts
import { defineConfig } from '@agentweave/core'
import myAgentAdapter from './adapters/myagent.ts'

export default defineConfig({
  outDir: 'dist',
  targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi', 'myagent'],
  adapters: [myAgentAdapter],
})
```

### 4.6 发布社区适配器 npm 包（兼容 TS 与预编译 JS/MJS）

- **包名规范**：
  - 官方包：`@agentweave/adapter-<name>`（在 `@agentweave/cli` 搜索中标记 `[官方]`）
  - 社区包：`agentweave-adapter-<name>`（在 `@agentweave/cli` 搜索中标记 `[社区]`）
- **版本契约与 `package.json` 写法**：
  - 声明 `agentweave.adapterApi: 1` 与 `peerDependencies["@agentweave/core"]`，加载器在执行代码前即校验版本兼容性；
  - 既可直接发布纯 TS（`exports: { ".": "./index.ts" }`），也可发布预编译 ESM（`exports: { ".": { "types": "./dist/index.d.mts", "import": "./dist/index.mjs" } }`）。

```json
{
  "name": "agentweave-adapter-myagent",
  "version": "1.0.0",
  "type": "module",
  "exports": {
    ".": {
      "types": "./dist/index.d.mts",
      "import": "./dist/index.mjs"
    }
  },
  "files": ["dist"],
  "agentweave": {
    "adapterApi": 1
  },
  "peerDependencies": {
    "@agentweave/core": "^1.0.0"
  }
}
```

> 自 `1.0.0` 起外部标准协议与适配器契约冻结（仅允许向后兼容的增量演进），社区适配器应使用 `"^1.0.0"`（或兼容旧版的 `">=0.7.0 <2.0.0"`），不要继续声明 `"^0.3.0"` 等 `0.x` 范围。

---

## 场景 5：GitHub Actions CI 构建与三种分发方式选型

| 分发方式                                | 推荐场景                                        | 仓库维护方式                                                                                                 |
| :-------------------------------------- | :---------------------------------------------- | :----------------------------------------------------------------------------------------------------------- |
| **主分支**                              | 纯文本小技能、零配置                            | CI 或本地构建后提交 `dist/`                                                                                  |
| **独立分支（如 orphan `dist`）**        | 想保持 `main` 干净且滚动更新最新构建            | `main` 仅存源码；CI 每次强推单提交 `dist` 分支，用户传 `--ref dist`                                          |
| **GitHub Releases（推荐含二进制仓库）** | 含二进制文件、需要版本回滚、免装 `git` 极速安装 | `main` 零构建产物与零二进制；CI 用 `agentweave-core build --pack` 打出 `agentweave-dist.tar.gz` 上传 Release |

### 5.1 官方 Composite GitHub Action 发布（推荐）

Release 资产命名约定：默认单包使用 `agentweave-dist.tar.gz`（免 GitHub API 限流直链）；同 Release 含多个插件包时使用 `<name>.agentweave.tar.gz`。

推荐使用官方 Composite GitHub Action（`bosens-China/AgentWeave/actions/release@v1`，定义于 `actions/release/action.yml`），一步完成 Node.js 环境初始化、构建打包与 Release 上传：

```yaml
name: Release AgentWeave Bundle
on:
  push:
    tags: ['v*']

permissions:
  contents: write

jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: bosens-China/AgentWeave/actions/release@v1
        id: release
        with:
          core-version: '1'
          create-release: 'true'
      - name: Verify packed archive (dry-run)
        run: npx @agentweave/install "${{ steps.release.outputs.archive-path }}" -t cursor,antigravity --dry-run --json
```

**常用输入（`with:`）**：

| 输入 | 默认值 | 说明 |
| :-- | :-- | :-- |
| `dir` | `.` | 插件源码项目目录（含 `agentweave.config.*` 或 `agentweave/`） |
| `core-version` | `latest` | 通过 `npx` 执行的 `@agentweave/core` 版本或 dist-tag（建议锁定 `'1'`） |
| `node-version` | `22` | `actions/setup-node@v4` 使用的 Node.js 版本 |
| `targets` | `''` | 可选，逗号或空白分隔的目标平台 ID（自动展开为多个 `--target`） |
| `out-dir` | `''` | 可选，传给 `--out` 的构建输出目录 |
| `plugin-version` | `''` | 可选，传给 `--version` 的插件版本覆盖值 |
| `pack-out` | `''` | 可选，传给 `--pack-out` 的归档输出路径 |
| `update` | `'false'` | 构建前是否传 `--update` 刷新远程 `imports` |
| `upload-release` | `'true'` | 是否使用 `gh release upload --clobber` 上传归档 |
| `release-tag` | `''` | 目标 Release Tag（留空自动回退 `github.event.release.tag_name` 或推送的 Tag） |
| `create-release` | `'false'` | Release 不存在时是否自动执行 `gh release create --generate-notes` |
| `token` | `${{ github.token }}` | `gh release` 使用的 `GH_TOKEN` |

**输出（`outputs:`）**：`archive-path`（归档绝对路径）、`out-dir`（构建输出目录）、`sha256`（归档 SHA-256 十六进制摘要）。

如需手动调用 CLI（不复用官方 Action），可直接运行 `npx @agentweave/core build . --out dist --pack` 并通过 `gh release create "${GITHUB_REF_NAME}" ./agentweave-dist.tar.gz --generate-notes` 发布。

### 5.2 主分支 / 独立分支 CI 校验模板

```yaml
name: Build AgentWeave Artifacts
on:
  push:
    branches: [main]
    paths: ['agentweave/**', 'agentweave.config.ts']

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - run: npx @agentweave/core build . --out dist --marketplace
      - name: Verify installer manifest (dry-run)
        run: npx @agentweave/install ./dist -t cursor -t antigravity --dry-run --json
```

> 产物推到独立分支（例如 `dist`）时，用户只需加 `--ref dist`：
> `npx @agentweave/install owner/repo --ref dist -t cursor -t codex -y`

---

## 场景 6：常见报错与边界排查

Windows 更新时若遇到 `EPERM` / `EBUSY`，安装器与管理端会先自动尝试可回滚的原地增量文件同步以绕开宿主的子目录句柄占用（无需关闭 Agent），并在成功后提示当前会话可能需要重新加载；Pi 管理端升级若遇旧摘要目录被占用，会先切换新版本并将旧目录延后清理；原地更新遗留的被占用空目录也会记入待清理清单并在 `--json` 中标出 `cleanupPending: true`。仅当目标文件本身被锁死或权限不足时才会回滚保留旧目录并输出可读报错，退出占用程序或检查权限后只需用 `-t antigravity` 等参数重试失败平台即可。对于已完成切换但遗留的旧摘要、临时目录或已释放空目录，写操作结束会自动顺手清理，也可运行 `npx @agentweave/install cleanup --all --dry-run` / `-y` 或 `agentweave plugin cleanup --dry-run` / `--yes` 手动清理。多目标安装即使返回非零退出码，其他平台也可能已经成功。

1. **报错「未找到构建清单 agentweave-build.json」**
   - 原因：目标仓库尚未运行 `@agentweave/core build`，或产物位于非默认子目录。
   - 解决：先执行 `npx @agentweave/core build .`，或安装时传 `--dir <子目录>`。`@agentweave/install` 有意不做源码编译。
2. **报错「该平台不支持独立插件包安装」/ `method: "unsupported"`**
   - 原因：目标平台 `pluginSupport: 'none'`（无插件包概念）或 `partial` 适配器未提供 `buildInstallPlan`。
   - 解决：散装平台请用 `@agentweave/cli` 管理同步；部分插件平台请补齐 `buildInstallPlan` 后重新构建。
3. **报错「构建清单或 installApiVersion 版本高于当前安装器」**
   - 原因：插件由更高版本 `@agentweave/core` 构建，引入了当前安装器尚不支持的步骤或清单版本。
   - 解决：改用最新安装器重试：`npx @agentweave/install@latest ...`。
4. **想把插件装到当前项目的 `.cursor/` 或 `.claude/`？**
   - AgentWeave 仅面向**用户级全局配置（`~` 下）**，不做项目级安装。
5. **如何在本地沙盒测试而不污染真实主目录？**
   - `npx @agentweave/install` 读取 `HOME` 环境变量，临时验证可直接指定：
     `HOME=/tmp/test-home npx @agentweave/install ./dist -t cursor -y`。
6. **MCP 中的插件路径和环境变量怎么写最通用？**
   - 插件内脚本路径统一写 `${PLUGIN_ROOT}/...`，构建时自动按平台转换（Claude 转为 `${CLAUDE_PLUGIN_ROOT}`、Cursor 转为 `${CURSOR_PLUGIN_ROOT}`、Codex/Antigravity 保持 `${PLUGIN_ROOT}`）；插件持久数据目录可写 `${PLUGIN_DATA}`（不会被误转为环境变量语法）。
   - 把 `${PLUGIN_ROOT}` 视为只读目录。宿主负责创建和清理数据目录。遇到 `${PLUGIN_DATA}` 兼容提醒时，可在 Node.js 脚本中选择备用路径。请把 `my-plugin` 换成实际插件名。

     ```js
     import { homedir } from 'node:os'
     import { join } from 'node:path'

     const dataDir =
       process.env.PLUGIN_DATA ||
       process.env.CLAUDE_PLUGIN_DATA ||
       join(homedir(), '.cache', 'my-plugin')
     ```

   - 密钥统一写 `${ENV_NAME}` 并在 `envVars` 中声明 Codex 放行白名单，不要硬编码明文（非 Codex 的 stdio 客户端默认继承宿主环境变量，构建与同步不会把 `envVars` 展开进 `env`，避免未设置的可选变量变成字面量）；平台专有字段（如 Antigravity 的 `oauth`、`variables`）可放进 `options.<targetId>` 透传。

---

## 场景 7：多仓库标准插件构建期聚合、组件裁剪与本地跨仓联调

适合把按不同职责或业务场景维护的多个独立标准插件仓库（各自仍可独立构建发版），在构建阶段聚合打包为一个统一的通用插件，并在顶层补充跨组件协作规则。

### 7.1 支持的三类上游子仓库形态

- **标准协议纯源码 / 外部命令型子仓**：按标准 `agentweave/` 维护 Skills、Rules、`npx` / `uvx` / HTTP 型 MCP 或 Python PEP 723 `uv run` 脚本（同时若子仓希望兼顾 `npx skills add owner/sub-repo` 且仓内含有自用 `.claude/skills/` 或测试 fixture，可在子仓根目录加 `{ "paths": ["./agentweave/skills"] }` 的 `skills.sh.json`）。
- **存量纯 Skills 仓库（零改动直吸）**：不含 `agentweave/` 与 `plugin.json` 的既有业务或技能仓（如技能位于 `skills/`、`.agents/skills/`、`.claude/skills/` 或根 `SKILL.md`），聚合器按优先技能容器目录自动发现且不读取 `skills-lock.json`，配合下方 `include` 白名单即可从 `.agents/skills/` 混合目录中精准只抽取本仓对外提供的 1~2 个技能。
- **需预打包本地脚本的 MCP 子仓**（如用 `pnpm` + `tsdown` 将 TypeScript MCP 打包为零依赖单文件 `dist/server.mjs`）：在子仓自己的 CI 中完成打包并执行 `agentweave-core build --pack` 上传 `agentweave-dist.tar.gz` 到 GitHub Release（归档内自动携带含 `copy` 产物的 `.agentweave-source/<name>/` 标准快照层，并对跨平台与快照间的相同文件内容自动按 SHA-256 去重压缩）。

### 7.2 聚合仓目录与 `agentweave.config.ts`

聚合仓无需拷贝维护任何上游源码，Git 仓库仅保留配置、锁文件与顶层编排层：

```text
my-unified-kit/
├── agentweave.config.ts
├── agentweave-lock.json          # 首次构建自动生成，提交至 Git 锁定精确版本与摘要
├── agentweave.local.ts           # 可选（加入 .gitignore），本机多仓开发目录映射
└── agentweave/
    ├── plugin.json               # 统一插件名称、版本与可选协议/构建器版本要求
    ├── rules/
    │   └── workflow.md           # 置顶统筹各子仓 Skills 与 MCP 的协作顺序
    └── skills/
        └── glue-helper/SKILL.md  # 可选：聚合仓补充的自有组件（同名可覆盖上游）
```

`agentweave.config.ts`：

```ts
import { defineConfig } from '@agentweave/core'

export default defineConfig({
  outDir: 'dist',
  targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi'],
  imports: [
    // 1. 标准协议子仓：支持精确版本（1.2.3）、SemVer 范围（^1.2.0 / ~1.2.0）、主版本号（1 / 1.x）或 #branch
    'your-org/base-dev-skills@^1.2.0',
    // 2. 存量业务/纯 Skills 仓（如 .agents/skills 下混有其他开发辅助技能，且无 Tag 或使用 Monorepo 前缀 Tag）：
    //    通过 include 严格白名单仅吸纳指定技能，无需修改原仓库
    {
      source: 'your-org/proposal-atlas',
      include: { skills: ['modernize-ecmascript'] },
    },
    {
      source: 'your-org/i18n-monorepo',
      tagPrefix: 'vite-v',
      version: '^4.0.0',
      include: { skills: ['integrate-i18n', 'use-i18n-cli'] },
    },
    // 3. 标准 MCP 子仓：通过 exclude 黑名单剔除子仓单独分发时自用的规则
    {
      source: 'your-org/cloud-mcp@1.x',
      exclude: {
        rules: ['standalone-only'],
      },
    },
  ],
})
```

`agentweave/plugin.json`（可选声明协议与构建器版本守门范围；1.0 起外部标准协议仅做向后兼容增量演进，建议使用 `>=1.0.0` 而非 `^0.x`）：

```json
{
  "name": "my-unified-kit",
  "version": "2.0.0",
  "protocolVersion": 2,
  "agentweave": ">=1.0.0",
  "description": "整合多仓库研发规范、Skills 与云服务 MCP 的通用插件"
}
```

### 7.3 本地跨仓联调、构建与更新上游版本

本机同时修改子仓与聚合仓时，无需先推送到 GitHub，可通过 `.gitignore` 忽略的 `agentweave.local.ts` 或 CLI `--override` 直接指向本地目录（若本地子仓配置了 `prepare` 命令会自动执行，且不会污染远程 `agentweave-lock.json`）：

```ts
// agentweave.local.ts（不提交至 Git）
export default {
  overrides: {
    'your-org/cloud-mcp': '../cloud-mcp',
  },
}
```

常用构建与更新命令：

```sh
# 首次构建：自动解析匹配的最高 SemVer 版本（优先拉 Release 归档，404 回退原生 Git），写入锁文件与 ~/.agentweave/cache/imports/
npx @agentweave/core build . --out dist --pack --json

# 命令行临时覆盖某个上游为本地目录进行联调构建
npx @agentweave/core build . --override your-org/cloud-mcp=../cloud-mcp --json

# 刷新指定上游（或全部上游）到满足 SemVer 范围的最新版本并更新 agentweave-lock.json
npx @agentweave/core update . your-org/cloud-mcp --json
npx @agentweave/core update . --json
```
