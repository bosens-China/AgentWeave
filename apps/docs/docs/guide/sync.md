# 同步资源

AgentWeave 以中央仓库为基准，对齐本机 Agent 的用户级全局配置。编辑或删除中央资源时，改动只保存到中央仓库，向目标应用改动需要单独执行同步。

## 全局规则（区块托管）

在左侧导航进入「全局规则 → 个人规则」页面，维护一份统一的个人全局规则正文：

- 同步时仅读写目标文件内的 `<!-- agentweave:start --> ... <!-- agentweave:end -->` 区块，区块外的第三方注释或平台专属指令完全不受影响。
- 状态检查只比对区块正文；支持一键从本机平台拉取内容，或在平台状态卡片上单独同步。
- 若文件里原本只有与中央一致的全文，首次同步会自动用区块包裹。
- 要移除平台上的全局规则，清空编辑器后点击「预览清除平台规则」，核对变更再确认。平台文件里有其他内容时会保留这些内容。

## 分发 Skills、MCP 与插件

在「中央仓库」（Skills、MCP、插件）中查看每项资源在各已安装平台上的同步状态：

- 点击单项「分发」、多选「批量分发」或「全量分发」，在预览弹窗核对变更后确认应用。
- CLI 命令示例：

```sh
agentweave sync claude skill --resource skill:review --apply
agentweave sync --all --apply
agentweave sync --target cursor --target codex plugin --resource plugin:review-kit --apply
```

## 插件分发与跨平台构建（`agentweave build`）

- **内置 4 大平台**（Codex、Claude Code、Cursor、Antigravity）以及声明了 `pluginSpec` 的外部平台均以原生完整插件交付。
- **跨平台 7 项能力**：
  - 通用层自动轻量转换：**基本信息（`plugin.json`）**、**Skills（`skills/`）**、**MCP（`mcp.json`）**、**子智能体（`agents/*.md`）**、**单层规则**（`rules/*.md` → Cursor `rules/*.mdc` 支持 `<!-- agentweave:cursor ... -->` 注释指令 / Antigravity `rules/AGENTS.md` / 不支持原生规则的平台默认降级写入全局规则区块 `<!-- agentweave:<pluginName>:start/end -->`）。
  - 平台专属层：**Hooks** 与**平台私货**（如 `.claude/hooks/hooks.json`、`.codex/.app.json`、`.cursor/rules/ts.mdc`、`.antigravity/hooks.json`）按 `.<targetId>/` 存放，编译时原样叠加到目标包根目录。
- **固定源码目录 `agentweave/` 与三级发现**：
  - 单插件仓库放在 `agentweave/` 下（`agentweave/plugin.json`、`agentweave/skills/`、`agentweave/mcp.json`、`agentweave/agents/`、`agentweave/rules/`、`agentweave/.<platform>/`）；monorepo 多插件支持 `agentweave/<plugin>/` 或 `<pkg>/agentweave/`。
  - GitHub 导入按固定三级优先级发现：① `agentweave/` 标准源码 → ② 内置 4 家原生格式（按 `agentweave-build.json` 自动去重） → ③ 已安装外部适配器兜底（`pluginSpec` / `discoverPlugin`）。
- **TypeScript 配置 `agentweave.config.ts` 与 CI 一键构建**：支持类似 `vite.config.ts` 的 `defineConfig(...)` 写法，可配置输出目录 `outDir`（默认 `dist`）、`targets`、`marketplace`（同时生成 Codex / Claude / Cursor 清单）、`copy`（支持 `{ from, to, targets? }`）以及 `adapters`（引入第三方平台构建插件）。运行 `agentweave build` 一键生成全部静态产物与 `agentweave-build.json`：

```ts
// agentweave.config.ts
import { defineConfig } from '@agentweave/core'

export default defineConfig({
  outDir: 'dist',
  marketplace: { name: 'my-marketplace', category: 'Productivity' },
  copy: ['LICENSE', { from: 'README.md', to: 'README.md' }],
  // adapters: [myAdapter], // 引入第三方平台构建插件
})
```

```sh
agentweave build . --out dist --marketplace
agentweave build . --target codex --target claude --target cursor --target antigravity --json
```

- **外部平台插件**不支持原生插件时，自动将插件内的 Skills 和 MCP 拆包分发，并在账本中记录 `parent` 归属。
- **以插件最新版为准**：升级插件时，原生插件整包替换；拆包组件按 `parent` 自动删除新版已移除的旧组件、覆盖变更组件并新增新组件。若更新包含新增 MCP 服务，预览会醒目提示确认。
- **独立 `npx` 安装与卸载器**：`agentweave build` / `agentweave-core build` 产出的 `agentweave-build.json` 附带各平台声明式安装步骤，终端可直接运行 `npx @agentweave/install <repo|dir>` 安装，以及 `npx @agentweave/install uninstall <pluginName>` 按平台卸载插件本体与注入的全局规则区块。

## 共享技能池（`~/.agents/skills`）

- Codex、Cursor 以及声明 `usesSharedSkills: true` 的外部平台统一将独立 Skills 写入 `~/.agents/skills`，不向各自私有目录重复复制。
- 账本记录每个共享技能的 `usedBy` 平台列表：单个平台移除该技能时仅移除其引用，仍有其他平台使用时保留磁盘文件，待最后一个引用解除（或勾选清理共享资源 / `--clean-shared`）后才删除。
- 若 Cursor 等平台在私有目录（如 `~/.cursor/skills`）残留与共享目录同名的副本，同步预览会提示重复，勾选清理重复副本（`--clean-duplicates`）即可一键收拢。

各目标支持的能力与外部纯 TypeScript 平台插件说明见[支持的 Agent](../reference/agents.md)。
