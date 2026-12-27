# AgentWeave 开发守门规则

改动本仓库代码、CLI 命令、协议类型或平台适配器时，必须遵循以下边界：

## 1. AI-First CLI 与分发边界

- **无 Web UI，CLI + Skill 为唯一主入口**：本仓库已彻底移除 `apps/web`、本地 HTTP/WebSocket 服务端及 `agentweave ui` / `serve` 命令；不得重新引入 Web 服务依赖（如 `hono`、`ws`）。
- **三枚正交原语（`inspect` / `sync` / `prune`）**：
  - `inspect` 纯只读，绝不修改设置、快照或目标平台文件；默认严格过滤 `managedBy: 'builtin'` 与 Claude `managedBy: 'account'`（`--all` 显示全部）。
  - `sync` 为中央仓库到目标平台的确定性单向新增与覆盖（不再因外部修改或独立安装器写入而阻断覆盖）；绝不隐式删除未纳管本地项，统一通过 `untracked` 列表汇报。
  - `prune` 默认只读预览（`dryRun: true`），仅在 `--apply` 且通过确认或 `--yes` 后于 `underSyncLock` 下执行删除，严格保护 `builtin`、`account`、`unverified-bundle`、`BUILTIN_MCP_RULES` 与外部软链接目标。
  - 所有管理型 CLI 命令均须支持 `--json`（静默纯 JSON 输出）、多目标参数、预览模式以及修改前的 `ctx.confirm` / `--yes` 确认。
- **AI-First `--json` 错误契约、默认精简输出与安全预览**：
  - `--json` 模式下任何报错（仅在 `--` 选项终结符之前判定 `--json`）必须向 `stdout` 输出结构化 `{ ok: false, error: { code, message, hint? } }` 并以退出码 `1` 退出，严禁混入非 JSON 文本或静默返回退出码 `0`。
  - 查询/预览类命令（`status`、`inspect`、`rules inspect`、`github preview`）在 `--json` 下默认省略大段原文与 base64 `files`（保留上游已算好的准确 `fileCount` / `filePaths` / `lineCount`，不以裁剪后子集覆写），统一通过 `--raw` 按需返回完整内容。
  - 所有清理/写操作（`prune`、`rules clean`、`plugin cleanup`）默认进入只读预览（`dryRun: true`），非交互终端绝不挂起。
- **差异分发策略（`store/sync-policy.json`）全链路一致**：`exclude` 优先级高于 `only`；任一共享池平台排除独立 Skill 时自动退出 `~/.agents/skills/` 并分流写入其余允许平台的私有技能目录（含 `~/.codex/skills`、`~/.cursor/skills`、`~/.pi/agent/skills`），旧共享副本标为 `excluded` 交由 `prune` 清理。所有读链路（`status`、`scan`、`inspect`、`sync`、`prune`）均须同步感知策略（包括 `plugin:<id>/...` 拆包组件的历史 binding 须同时校验所属插件是否被排除）；`inspect` 探测软链接必须容错 `ELOOP` / `EACCES`，绝不因损坏软链接崩溃。
- **真实目录复制与轻量账本**：跨平台分发全程采用真实文件复制（按内容与权限哈希跳过未变文件、Windows 占用自动回退为可回滚的原地增量同步、禁止符号链接分发）。分发账本（`~/.agentweave/distribution/<target>.json`）仅保留轻量元数据，禁止重新引入 `backup` / `nativeMcp` 备份膨胀机制，读写时自动剥离历史遗留备份字段。
- **规则区块标识安全与原地包裹**：`upsert-instruction-block` 必须校验 `step.blockId === pluginInstructionBlockId(pluginName)`，禁止清单篡改个人规则块或其他插件块；本机未托管文件导入/扫描时必须先剥离插件规则块（`stripPluginManagedBlocks`）；首次同步目标文件未含受管块但剥离插件块与 `.mdc` 头后的正文与中央 `store/AGENTS.md` 等价时，原地包裹既有正文，绝不追加重复副本。

## 2. Monorepo 打包与运行时边界

- **`@agentweave/install` 零外部运行时依赖**：`packages/installer/` 禁止在运行时导入 `@agentweave/core`（会拖入 `jiti` / `semver` 导致产物暴涨）；只能依赖 `@agentweave/protocol`、`@agentweave/protocol/node` 与 `@agentweave/adapters`。
- **`@agentweave/protocol` 零 `node:*` 根导出**：所有依赖 `node:*` 的工具函数必须放在 `@agentweave/protocol/node`（`packages/protocol/src/node-*.ts`），不得从 `packages/protocol/src/index.ts` 导出，保持协议根导出运行时无关与浏览器安全。
- **官方适配器统一收口于 `adapters/`**：5 个官方平台（`codex`、`claude`、`cursor`、`antigravity`、`pi`）统一在根级私有包 `adapters/` 注册并由三端 `tsdown` 内联打包，不拆独立 npm 包；内置平台检测仅凭可执行文件或桌面应用，不凭残留配置目录判定已安装。
- **被内联打包库的运行时版本号必须静态内联**：`@agentweave/core` 等会被 `packages/cli` 打包进单文件 `dist/cli.mjs` 的包，运行时读取自身版本号必须通过构建期静态常量（如 `CORE_PACKAGE_VERSION`），禁止通过 `import.meta.url` 查找相对 `package.json`（否则打包后静默退化为 `0.0.0` 并破坏 `requiresCore` 校验）。
- **CLI 集成测试禁止硬编码 `dist/` 构建产物**：CI（`.github/workflows/release.yml`）在 `pnpm build` 之前执行 `pnpm test`，调用 CLI 子进程的单元测试必须通过 `node_modules/.bin/tsx` 直接执行 `packages/cli/src/cli.ts`（并同时设置 `HOME` 与 `USERPROFILE`、Windows 目录 `symlink` 传 `'junction'`），禁止直接执行 `packages/cli/dist/cli.mjs` 导致干净环境 `ENOENT`。

## 3. 外部标准协议冻结（Additive-Only）

- **1.0 起仅允许向后兼容的增量演进**：自 `1.0.0` 起冻结外部标准协议表面，不再对 `plugin.json`、`mcp.json`、`hooks.json`、`rules/`、`agents/`、`agentweave-build.json`（含 `installApiVersion`）、`agentweave-lock.json` 与 Release 归档（`agentweave-dist.tar.gz` / `.agentweave-archive.json`）的消费契约做破坏性变更。
- **兼容 0.7.x 下游仓库与安全版本守门**：`@agentweave/protocol`、`@agentweave/core` 与 `@agentweave/install` 必须保持对既有 `0.7.x` 下游插件仓库与历史归档的向后兼容。协议基线（如 `SUPPORTED_PLUGIN_PROTOCOL_VERSIONS = [1, 2]`）仅允许增量扩展；读取 `agentweave-lock.json`、`pending-cleanup.json` 或 `agentweave-build.json` 遇到更高未知版本时，必须安全跳过或给出清晰升级提示，绝不静默覆盖或误删。

## 4. 文档与全量 `agentweave/skills/` 同步清单

每次新增或调整功能、CLI 参数、协议能力、GitHub Action 或内置平台后，提交前必须逐一核对并同步更新：

1. `README.md`
2. `docs/PRD.md`
3. **仓库 `agentweave/skills/` 下的全部文件**（包括 `agentweave/skills/agentweave-core/SKILL.md`、`agentweave/skills/agentweave-core/references/scenarios.md`、`agentweave/skills/agentweave-cli/SKILL.md`）

- **官方插件提交前缀约定**：`agentweave/` 作为独立发布组件由 `release-please` 管理版本。仅更新 `README.md` / `docs/` 时使用 `docs:`；当 `agentweave/skills/` 同步了新能力或修正错误、需要推进插件版本号时，请单独以 `feat(plugin):` 或 `fix(plugin):` 提交。
- **`release-please` 升版红线（禁止手改版本号）**：本仓 `release-candidate.mjs` 仅在 `release-please--branches--main*` 发布 PR（带 `autorelease: pending` 标签）合并后自动发包。需要跨组件大版本升级或指定目标版本时，禁止手改 `.release-please-manifest.json` 或各包 `package.json` 的 `version`，必须在触及对应组件路径的提交中使用 `Release-As: x.y.z` footer 由 `release-please` 生成 Release PR。

## 5. 大功能推送前走查清单

完成较大改动准备提交推送前，按以下 5 项收口：

1. **CLI 与真机沙盒冒烟**：使用隔离沙盒 `HOME` / `AGENTWEAVE_HOME`（涉及平台清单或原生安装时配合 `CODEX_HOME` 等）验证核心命令（`inspect`、`sync`、`prune`、构建与安装）、帮助说明、确认提示与 `--json` 输出，结束后清理沙盒。
2. **未提交代码审查**：检查边界条件、路径与标识安全、并发竞态与回归风险。
3. **400 行文件扫描**：本次新增或修改的非测试源码文件超过 400 行时先拆分（历史未改动文件不顺手重构）。
4. **中文文案与全量文档 / `agentweave/skills/` 检查**：统一术语、标点与中英文空格，确认文档和全部 `agentweave/skills/` 无遗漏。
5. **全量验证与原子提交**：依次跑通 `pnpm run typecheck && pnpm run lint && pnpm run build && pnpm test && pnpm build:plugin`，按职责做原子提交并推送。

## 6. 平台收录与跨平台标准边界

决定是否适配新平台、如何处理平台差异时，遵循以下边界，避免为了上层编排工作台或平台私有特性把通用标准拖重：

- **聚焦底层 Agent 引擎，上层编排工作台默认不进官方核心列表**：官方内置适配器只面向直接消费 Skills、MCP、全局规则与通用插件的底层 AI Coding Agent（如 `codex`、`claude`、`cursor`、`antigravity`、`pi` 等）。上层多 Agent 编排工作台（如 Paseo、T3 Code、Orca、Conductor 等）底层仍复用本机 Agent 的配置，原则上不纳入官方核心列表；若某工作台确有独立的通用配置入口（如统一 MCP 网关），仅按需以轻量可选/社区适配器形态支持对应交集，不强行拉进核心必保清单。
- **只抽象最大公约数，私有能力诚实降级**：通用插件与中央仓库只收口行业收敛的通用资产（`SKILL.md`、MCP、全局规则、通用子智能体与标准插件包），不强行抽象单平台私有能力（如 App 级 UI/侧边栏插件、专属工作流脚本、桌面宿主内置私有 MCP）。平台独有配置走专属叠加目录（overlay）透传；目标平台无法表达或不兼容的项，应在预览与同步阶段明确跳过并提示，不静默写入会导致目标客户端报错的配置。
- **优先打磨底层平台的语义防踩坑**：跨平台同步必须遵循目标平台的校验与运行时语义（例如 Pi 对 MCP 名称字符的限制、Codex 可选放行白名单 `env_vars` 在非 Codex 的 stdio 客户端默认继承 `process.env` 时不展开为 `${VAR}` / `${env:VAR}` 模板），并通过 `BUILTIN_MCP_RULES` 防止宿主私有内置 MCP 扩散到其他平台。
- **平台清单与 `$schema` 宽进严出 + 真机沙盒冒烟**：写出到各平台的插件清单与 `$schema` 必须严格采用官方客户端真机白名单版本（例如 Codex 写出 `1.0.0`、读取端宽进兼容 `1.x`）；每次改动平台清单格式、字段白名单或 `$schema` 前，必须使用隔离临时目录（如 `CODEX_HOME=$(mktemp -d)`）对本机真实 CLI 执行真机沙盒冒烟验证，确认官方客户端能实际加载安装后再提交。
- **Windows 路径规范化与原生 CLI 共享配置重读**：匹配平台内置项或本地路径时，必须先剥离 Windows 原生 Rust CLI（如 Codex）写入的 `\\?\` / `\\?\UNC\` 逐字前缀并在 `win32` 下大小写不敏感比对；同一轮 `sync` / `prune` 中若原生 CLI 子命令（如 `codex plugin install/remove`）改写了共享配置文件（如 `config.toml`），后续操作同一文件的批次（如 `mcp-batch`）必须重新读取最新文件并重算计划，禁止沿用调用前的旧哈希。
- **GitHub 大仓部分克隆与多清单去重**：GitHub 预览与发现必须采用 `--filter=blob:none` 稀疏部分克隆 + `ls-tree -rz` + 路径收敛 + 批量 `git fetch --stdin`，禁止整仓全量拉取；兜底发现器（如 Pi）遇到已存在原生平台清单目录（`.codex-plugin` / `.claude-plugin` 等）时必须跳过，避免重复产出残缺 `portable` 插件。
