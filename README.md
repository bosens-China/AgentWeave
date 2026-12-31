<div align="center">
  <img src=".github/assets/hero-banner.jpg" alt="AgentWeave" width="100%" />
  <h1>AgentWeave</h1>
  <p>AI-First 的本机多 Agent 全局配置管理工具与跨平台插件标准工具链。</p>
  <p>
    <a href="https://www.npmjs.com/package/@agentweave/cli"><img src="https://img.shields.io/npm/v/@agentweave/cli?label=npm&color=2563eb" alt="npm version" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D22.13-4f46e5" alt="Node.js >= 22.13" />
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-64748b" alt="MIT License" /></a>
  </p>
</div>

AgentWeave 面向多 AI Coding Agent 日常协作场景，围绕统一标准协议集中管理用户级 **Skills、MCP、全局规则与跨平台插件（Skills、MCP、Rules、Agents、标准 Hooks、平台叠加配置与多仓库构建期聚合）**。内置支持 Codex、Claude Code、Cursor、Antigravity 和 Pi（有限支持），并可通过纯 TypeScript 外部适配器扩展更多平台。

```mermaid
flowchart LR
  S1["中央仓库 ~/AgentWeave/store/"] --> Core["AgentWeave（AI Skill · CLI · Core）"]
  S2["标准插件源码 agentweave/"] --> Core
  Core --> T1["Codex"]
  Core --> T2["Claude Code"]
  Core --> T3["Cursor"]
  Core --> T4["Antigravity"]
  Core --> T5["Pi / 外部适配器"]
```

## 使用方式

| 使用场景                                                               | 推荐入口                       | 特点与边界                                                                                            |
| :--------------------------------------------------------------------- | :----------------------------- | :---------------------------------------------------------------------------------------------------- |
| **一键安装或卸载单个跨平台插件**（适合插件作者写进 README 给终端用户） | `npx @agentweave/install`      | 零运行时依赖、装完即走；不建立中央仓库，直接消费 `agentweave-build.json` 写入各平台全局目录           |
| **统一管理本机多 Agent 全局配置**（Skills、MCP、全局规则和插件）       | `@agentweave/cli` + 内置 Skill | 以 `~/AgentWeave/store/` 为唯一权威源，围绕 `inspect`、`sync`、`prune` 完成盘点、确定性同步与显式清理 |

## 接入 AI 协作

本仓库本身是一个标准 AgentWeave 插件，内置 `agentweave-core` 和 `agentweave-cli` 官方 Skill。将其安装到本机 Agent 后，日常操作可直接用自然语言交由 AI 编排与执行，人类只负责表达意图与审批变更。

### 安装官方 Skill

使用 `--all` 自动安装到本机已检测到的平台（官方平台按可执行程序或桌面应用识别，仅保留配置目录不会触发安装）：

```sh
npx @agentweave/install bosens-China/AgentWeave --all
```

如仅需安装两个官方 Skill（`agentweave-cli`、`agentweave-core`），也可直接使用：

```sh
npx skills add bosens-China/AgentWeave
```

指定单个或多个目标平台、预览安装路径或卸载清理：

```sh
npx @agentweave/install bosens-China/AgentWeave -t codex,cursor
npx @agentweave/install bosens-China/AgentWeave --all --dry-run
npx @agentweave/install uninstall agentweave --all
npx @agentweave/install cleanup --all --dry-run
```

安装与同步全程采用真实目录复制（按内容与执行权限跳过未变文件，不使用符号链接）。Windows 下若宿主占用插件子目录，会自动回退为可回滚的原地增量同步，无需关闭客户端。

### 让 AI 接手工作

安装完成后，Agent 会加载官方 Skill：

- [`agentweave-core`](agentweave/skills/agentweave-core/SKILL.md)：编写跨平台插件、配置多仓库聚合、开发外部平台适配器、构建 Release 归档与一键安装。
- [`agentweave-cli`](agentweave/skills/agentweave-cli/SKILL.md)：执行 `inspect` 盘点、将各平台配置整理入中央仓库、确定性 `sync` 分发以及审批后执行 `prune` 清理。

你可以直接向 Agent 提需求，例如：

- “盘点我本机 Codex、Claude Code 和 Cursor 的 Skills、MCP 与全局规则，整理进中央仓库后同步到全部平台”
- “检查各平台有哪些不在中央仓库里的多余插件和散装 Skill，列出清单待我确认后清理”
- “把当前仓库改造成 AgentWeave 跨平台插件，并配置 GitHub Actions 自动打包发布 Release”
- “把多个独立 Skill 和 MCP 仓库在构建期聚合成一个通用插件并编写协作规则”

## AI-First CLI

全局安装 `@agentweave/cli` 后，可在终端直接操作或交由 AI Agent 以 `--json` 静默调用：

```sh
npm install -g @agentweave/cli
```

核心管理流程围绕 `inspect`、`sync`、`prune` 展开（所有查询与预览命令均支持 `--json`，写入命令默认预览并在确认或传入 `--yes` 后执行）：

- **`inspect`（只读盘点与体检）**：扫描本机各平台非内置资源、物理路径与中央仓库对比状态，同时只读发现全局 Hooks、提示跨平台插件能力落差并检测 GUI 桌面端裸解释器 `PATH` 风险，绝不修改任何配置文件。
- **`sync`（确定性单向同步）**：以 `~/AgentWeave/store/` 为准，默认全量分发并支持通过 `agentweave policy` 配置平台黑名单（`exclude`）与资源限定平台（`only`），对允许的资源直接新增或覆盖，并自动将历史软链接 Skill 规范化为真实目录副本（不触碰外部目标）；绝不隐式删除未纳管或被排除的本地项，而是在输出中返回 `untracked` 列表供审阅。
- **`prune`（显式冗余清理）**：默认预览不在中央仓库中或被策略排除的非内置插件、MCP、散装或被插件遮蔽的 Skill 与孤立规则区块，经确认后精准清理（严守内置项、账号项与软链接目标安全）。
- **`remote`（可选跨设备 Git 同步与守护）**：默认关闭、按需启用；以自有 Git 仓库（公有或私有自选）同步 `~/AgentWeave/store/`，首次新机接入自动并集合并并支持冲突抉择，日常变更自动推送、拉取时精准清理远端已删资源并分发，并可按需开启轻量轮询守护进程、系统原生开机自启与冲突桌面提醒。

常用命令：

```sh
agentweave inspect --json                         # 只读盘点本机资源、全局 Hooks、插件能力落差与 PATH 风险
agentweave sync --all                             # 预览全平台同步差异并列出 untracked 项
agentweave sync --all --apply --yes               # 确定性单向同步中央仓库到全部已检测平台
agentweave policy exclude pi plugin:ponytail      # 配置平台黑名单（或用 policy only 限定单资源目标平台）
agentweave prune --all                            # 预览待清理的冗余项（含共享技能池与策略排除项）
agentweave prune --all --apply --yes              # 确认执行冗余清理
agentweave rules inspect --json                   # 全景盘点各平台常驻规则（含额外 .mdc 与插件规则）
agentweave rules sync                             # 预览全局规则区块同步（保留文件其余内容）
agentweave github add bosens-China/AgentWeave     # 从 GitHub 导入插件至中央仓库
agentweave remote init git@github.com:you/cfg.git # 可选：预览或绑定自有 Git 仓库做跨设备同步（交互终端支持无参引导）
agentweave remote config --interval 120           # 可选：持久化调整轮询间隔、自动推送或通知开关
agentweave remote autostart enable                # 可选：开启系统原生开机自启与后台轮询守护
agentweave self-update                            # 检查并通过当前包管理器升级 @agentweave/cli
```

## 标准协议与 GitHub Action 发布

外部标准协议（`plugin.json`、`mcp.json`、`hooks.json`、`rules/`、`agents/`、`agentweave-build.json` 与 Release 归档）自 1.0 起保持向后兼容的增量演进。插件仓库可通过 `@agentweave/core` 本地或 CI 一键编译多平台成品包并打包 `agentweave-dist.tar.gz`：

```sh
npx @agentweave/core build . --out dist --pack
```

推荐使用官方 Composite GitHub Action（`actions/release/action.yml`）自动完成构建、打包并上传到 GitHub Release：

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

发布后，终端用户即可通过 `npx @agentweave/install owner/repo --all` 免限流直拉 Release 归档安装到本机各平台。

## License

[MIT](./LICENSE)
