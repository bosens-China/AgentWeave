# AgentWeave 插件开发、构建与安装多场景实战手册

本文档面向开发者与 AI Agent，提供可直接套用的完整配置、纯 TypeScript 平台插件模板、多场景命令与排错方案。

---

## 场景 1：从零创建单插件仓库并本地验证安装

适合团队或个人维护一套跨平台工具包（同时包含 Skills、MCP、子智能体、规则与平台专属 Hooks）。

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
  "author": { "name": "team" }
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

内置 4 平台的全局落盘行为：

- **Codex**（`native-cli`）：调用本机 `codex` 原生 CLI 安装成品包。
- **Claude Code**（`native-cli`）：调用本机 `claude` 原生 CLI 安装成品包。
- **Cursor**（`package`）：`copy-dir` 复制成品包到 `~/.cursor/plugins/local/<pluginName>`。
- **Antigravity**（`package`）：`copy-dir` 复制成品包到 `{{antigravityRoot}}/plugins/<pluginName>`（自动解析 `~/.gemini/config` 或旧版 `~/.gemini/antigravity`）。

---

## 场景 2：Monorepo 多插件仓库与按需安装

适合一个仓库维护多个独立插件，一次性构建出统一索引，安装时可按插件名筛选。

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

### 3.1 终端用户的标准安装姿势

```sh
# GitHub 简写
npx @agentweave/install owner/my-team-kit -t cursor -t codex

# 完整 HTTPS URL + 指定分支/标签
npx @agentweave/install https://github.com/owner/my-team-kit --ref v1.2.0 --all -y

# 产物不在根目录或 dist/，而在自定义子目录（如 release/agents）
npx @agentweave/install owner/my-team-kit --dir release/agents -t antigravity -y
```

执行机制：

1. 自动将远程仓库**浅克隆（`git clone --depth 1`）到系统临时目录**。
2. 定位并校验 `agentweave-build.json`。
3. 按 `install.steps` 依次执行全局安装，且所有路径强制校验在用户主目录 `~` 内（拦截 `..` 和越权符号链接）。
4. 无论成功还是失败，在 `finally` 中自动删除临时克隆目录，不留垃圾文件。

### 3.2 AI Agent 推荐的两步安全调用模板

当 AI Agent 帮用户安装远程插件时，强烈建议按「先 `--dry-run --json` 检查 → 再 `-y --json` 执行」两步走：

```sh
# 第一步：获取安装计划（不改动本机任何文件）
npx @agentweave/install owner/my-team-kit --all --dry-run --json

# 检查返回 JSON 中的 results[].status / steps / destination 路径确认安全
# 第二步：执行安装
npx @agentweave/install owner/my-team-kit --all -y --json
```

---

## 场景 4：编写纯 TypeScript 外部平台插件（`defineAdapter`）

无论是让 `@agentweave/core` 编译出新平台产物，还是让 `agentweave` Web / 管理 CLI 支持新平台的发现与分发，**全部统一用纯 TypeScript 编写**（`defineAdapter(...)`），运行时通过 `jiti` 加载，无需预编译 JS。

### 4.1 三档插件能力对比

| 档位     | `pluginSupport` | 适用平台                                                        | 关键配置                                                                                         |
| :------- | :-------------- | :-------------------------------------------------------------- | :----------------------------------------------------------------------------------------------- |
| 完整插件 | `'full'`        | 平台原生支持插件目录                                            | 声明 `pluginSpec`，零代码自动享有编译 + `agentweave-build.json` 安装步骤                         |
| 部分插件 | `'partial'`     | 平台只原生支持部分组件（如 Pi 仅包管理 Skills，MCP 需另行写入） | 自定义 `compile` + `buildInstallPlan`（构建/安装）与 `readPlugins` / `planPlugins`（管理端同步） |
| 拆包分发 | `'none'`        | 平台无插件概念，只认 Skills 目录 + MCP 配置文件（如 OpenCode）  | 只需声明 `skills` / `mcp` / `instructions`，Core 自动生成 `copy-skills` + `merge-json` 安装步骤  |

### 4.2 模板 A：零代码完整插件平台（`full` + `pluginSpec`）

```ts
// adapters/myagent.ts
import { defineAdapter } from '@agentweave/core'

export default defineAdapter({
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
    supportsAgents: true,
    rulesFormat: 'antigravity',
  },
  detectCommands: ['myagent'],
  detectPaths: ['~/.myagent'],
})
```

### 4.3 模板 B：自动拆包平台（`none`，以 OpenCode 为例）

```ts
// adapters/opencode.ts
import { defineAdapter } from '@agentweave/core'

export default defineAdapter({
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

> `@agentweave/core` 会为该平台自动生成 `method: "unpack"` 的声明式安装计划：把 Skills 复制到 `~/.agents/skills`，把转码后的 MCP 合并写入 `~/.config/opencode/opencode.json` 的 `mcp` 字段。下游 `npx @agentweave/install` 即使完全不认识 OpenCode，也能直接安装成功！

### 4.4 模板 C：自定义编译与安装步骤（`partial`，以 Pi 为例）

当平台需要自定义目录结构或额外登记步骤（例如写入 `~/.pi/agent/settings.json` 的 `packages` 数组），在 `defineAdapter` 中提供 `compile` 和 `buildInstallPlan`：

```ts
import { defineAdapter } from '@agentweave/core'

export default defineAdapter({
  id: 'pi',
  name: 'Pi',
  root: '~/.pi/agent',
  pluginSupport: 'partial',
  detectCommands: ['pi'],
  detectPaths: ['~/.pi/agent'],

  compile(source) {
    // 返回编译后的 { tree: { files, modes }, warnings }
    // 完整参考仓库内 examples/pi-adapter/index.ts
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

### 4.5 在 Core 构建中接入外部适配器

```ts
// agentweave.config.ts
import { defineConfig } from '@agentweave/core'
import piAdapter from './adapters/pi.ts'
import opencodeAdapter from './adapters/opencode.ts'

export default defineConfig({
  outDir: 'dist',
  targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi', 'opencode'],
  adapters: [piAdapter, opencodeAdapter],
})
```

### 4.6 发布为纯 TS npm 平台插件包

- **包名规范**：
  - 官方 / 组织内置包：`@agentweave/adapter-<name>`（在 Web/CLI 中自动标记为 **`内置`**）
  - 社区外部包：`agentweave-adapter-<name>`（在 Web/CLI 中自动标记为 **`外部`**）
- **`package.json` 写法（无需编译为 JS）**：

```json
{
  "name": "agentweave-adapter-myagent",
  "version": "1.0.0",
  "type": "module",
  "main": "./index.ts",
  "exports": { ".": "./index.ts" },
  "files": ["index.ts"],
  "peerDependencies": {
    "@agentweave/core": "^0.4.0"
  }
}
```

---

## 场景 5：GitHub Actions CI 自动构建可安装产物

如果希望用户随时执行 `npx @agentweave/install owner/repo --all -y` 直接装到最新版，可以在 CI 中运行 `agentweave-core build` 并将 `dist/`（含 `dist/agentweave-build.json`）提交到发布分支（如 `dist` 或 `main`）：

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
          node-version: 22
      - run: npm ci
      - run: npx @agentweave/core build . --out dist --marketplace
      - name: Verify installer manifest (dry-run)
        run: npx @agentweave/install ./dist -t cursor -t antigravity --dry-run --json
```

> 产物推到独立分支（例如 `artifacts`）时，用户只需带 `--ref artifacts`：
> `npx @agentweave/install owner/repo --ref artifacts -t cursor -t codex -y`

---

## 场景 6：常见问题与排错清单

1. **报错「未找到构建清单 agentweave-build.json」**
   - 原因：目标仓库没有运行 `@agentweave/core` 构建，或构建产物在非默认子目录。
   - 解决：先在源码仓库执行 `npx @agentweave/core build .`，或安装时传 `--dir <构建子目录>`。不要指望 `@agentweave/install` 直接编译源码——这是刻意的极简边界。
2. **报错「该平台插件未声明 buildInstallPlan 安装元数据」**
   - 原因：第三方自定义 `compile` 适配器没有返回 `buildInstallPlan`，所以构建清单里标为 `supported: false` / `method: "unsupported"`。
   - 解决：在对应 TS 适配器中补齐 `buildInstallPlan(...)` 返回声明式 `steps`（`copy-dir` / `copy-skills` / `merge-json` / `register-json-array` / `native-cli`），重新构建即可。
3. **想把插件装到当前项目的 `.cursor/` 或 `.claude/`？**
   - AgentWeave 只管理**用户级全局配置（`~` 下）**，有意不做项目级安装。
4. **本地测试时如何不污染自己真实主目录？**
   - `npx @agentweave/install` 读取 `HOME` 环境变量，临时验证可直接指定：`HOME=/tmp/test-home npx @agentweave/install ./dist -t cursor -y`。
5. **MCP 中的插件路径和环境变量怎么写最通用？**
   - 插件内脚本路径统一写 `${PLUGIN_ROOT}/...`，构建时自动按平台替换为目标语法（如 Claude 自动转为 `${CLAUDE_PLUGIN_ROOT}`）。
   - 敏感密钥统一写成 `${ENV_NAME}` 并在 `envVars` 中声明，不要把明文密钥硬编码进 `mcp.json`。
