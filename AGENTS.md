# AgentWeave 开发守门规则

改动本仓库代码、路由、CLI 命令或平台适配器时，必须遵循以下边界：

## 1. Web 路由与暗黑模式

- **新增 Web 路由必须同步后端白名单**：在 `apps/web/src/routes/` 新增页面路由时，必须同步把路径加入 `packages/cli/src/server.ts` 的 `spaRoutes`，否则侧边栏点击正常但直接访问或刷新页面会返回 404。
- **暗黑模式同步双标记**：`apps/web/src/hooks/use-theme.ts` 必须同时维护 `document.documentElement.dataset.theme` 与 `.dark` 类名（供 UnoCSS `dark:*` 生效）；`apps/web/src/app.tsx` 暗黑模式下需保持 `components.Button.dangerColor: '#ffffff'`，避免白色主按钮的深色文字 token 污染红色危险按钮。

## 2. Monorepo 打包与运行时边界

- **`@agentweave/install` 零外部运行时依赖**：`packages/installer/` 禁止在运行时导入 `@agentweave/core`（会拖入 `jiti` / `semver` 导致产物暴涨）；只能依赖 `@agentweave/protocol`、`@agentweave/protocol/node` 与 `@agentweave/adapters`。
- **`@agentweave/protocol` 浏览器安全**：`apps/web` 会直接导入 `@agentweave/protocol`，因此所有依赖 `node:*` 的工具函数必须放在 `@agentweave/protocol/node`（`packages/protocol/src/node-*.ts`），不得从 `packages/protocol/src/index.ts` 导出。
- **官方适配器统一收口于 `adapters/`**：5 个官方平台（`codex`、`claude`、`cursor`、`antigravity`、`pi`）统一在根级私有包 `adapters/` 注册并由三端 `tsdown` 内联打包，不拆独立 npm 包；内置平台检测仅凭可执行文件或桌面应用，不凭残留配置目录判定已安装。

## 3. Web ↔ CLI 1:1 对齐与规则区块安全

- **功能 1:1 对齐**：新增或修改 Web 能力时，同步补齐管理型 CLI 命令（支持 `--json`、多目标参数、预览模式以及修改前的 `ctx.confirm` / `--yes` 确认）。
- **规则区块标识安全**：`upsert-instruction-block` 必须校验 `step.blockId === pluginInstructionBlockId(pluginName)`，禁止清单篡改个人规则块或其他插件块；本机未托管文件导入/扫描时必须先剥离插件规则块（`stripPluginManagedBlocks`）。

## 4. 文档与全量 `agentweave/skills/` 同步清单

每次新增或调整功能、CLI 参数、Web 页面或内置平台后，提交前必须逐一核对并同步更新：

1. `README.md`
2. `docs/PRD.md`
3. **仓库 `agentweave/skills/` 下的全部文件**（包括 `agentweave/skills/agentweave-core/SKILL.md`、`agentweave/skills/agentweave-core/references/scenarios.md`、`agentweave/skills/agentweave-cli/SKILL.md`）

- **官方插件提交前缀约定**：`agentweave/` 作为独立发布组件由 `release-please` 管理版本。仅更新 `README.md` / `docs/` 时使用 `docs:`；当 `agentweave/skills/` 同步了新能力或修正错误、需要推进插件版本号时，请单独以 `feat(plugin):` 或 `fix(plugin):` 提交。

## 5. 大功能推送前走查清单

完成较大改动准备提交推送前，按以下 6 项收口：

1. **浏览器 UI / UX 走查**：用隔离沙盒 `HOME` / `AGENTWEAVE_HOME` 启动本地 UI，检查路由直接刷新、亮/暗黑模式对比度、窄屏换行与核心交互，结束后关闭服务并清理沙盒。
2. **UI 与 CLI 1:1 核查**：核对页面功能、命令行参数、帮助说明、确认提示与 `--json` 输出。
3. **未提交代码审查**：检查边界条件、路径与标识安全、并发竞态与回归风险。
4. **400 行文件扫描**：本次新增或修改的非测试源码文件超过 400 行时先拆分（历史未改动文件不顺手重构）。
5. **中文文案与全量文档 / `agentweave/skills/` 检查**：统一术语、标点与中英文空格，确认文档和全部 `agentweave/skills/` 无遗漏。
6. **全量验证与原子提交**：依次跑通 `pnpm run typecheck && pnpm run lint && pnpm run build && pnpm test`，按职责做原子提交并推送。
