# 开发说明

## 准备环境

源码开发使用 pnpm workspace。支持 Node.js 22.18 起的 22.x、24.11 起的 24.x，以及从 26 起的版本。在仓库根目录运行下面的命令安装依赖，并启用项目的预提交检查。

```sh
npm run setup
```

## Workspace 结构

仓库维护三个公开 npm 入口包，所有官方平台适配器以私有 monorepo 包统一维护并在构建入口包时内联打包。

| 目录                 | 包名 / 可见性                  | 内容                                                                                                                              |
| -------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`      | `@agentweave/core`（公开）     | 跨平台插件源码规范、编译器、提取器、适配器 SDK 与 `agentweave-core` 构建 CLI。                                                    |
| `packages/installer` | `@agentweave/install`（公开）  | 零运行时依赖的独立插件安装与卸载 CLI（`agentweave-install`），严格消费 `agentweave-build.json` 并按平台派发卸载。                 |
| `packages/cli`       | `@agentweave/cli`（公开）      | 管理型 CLI（`agentweave`）、本机 WebSocket 接口、静态网页服务（`agentweave ui` 内置 `apps/web` 构建产物）与同步引擎。             |
| `adapters/`          | `@agentweave/adapters`（私有） | 统一官方平台适配器注册表（`codex`、`claude`、`cursor`、`antigravity`、`pi`），按 4 阶段纯 TypeScript 能力对象提供给三端内联打包。 |
| `apps/web`           | `@agentweave/web`（私有）      | React TSX 管理界面，构建直出 `packages/cli/dist/ui/`，随 `@agentweave/cli` 一并发布。                                             |
| `packages/protocol`  | `@agentweave/protocol`（私有） | 内部共享协议与类型定义，在构建公开包时内联打包。                                                                                  |
| `apps/docs`          | `@agentweave/docs`（私有）     | 使用 Rspress 构建的文档站。Markdown 源文件位于 `apps/docs/docs`。                                                                 |

## 本地开发

在仓库根目录运行以下命令。依赖已安装时，直接运行 `pnpm dev`。

```sh
pnpm install
pnpm dev
```

打开 [本地网页](http://127.0.0.1:5173)。Vite 在 `127.0.0.1:5173` 提供网页，并将 `/ws` WebSocket 连接转发到 `127.0.0.1:10107`。按 `Ctrl+C` 停止开发服务。需要分别启动时，可用 `pnpm dev:web` 和 `pnpm dev:api`。

### CLI 和网页

CLI 直接调用 `packages/cli/src/service/index.ts`。网页在同源的 `/ws` 上调用同一组操作，按请求 ID 匹配结果或错误。HTTP 提供页面和静态文件。同一仓库发生 CLI 或网页操作后，服务通过连接推送 `workspace-changed`，已打开的网页重新读取状态。连接恢复时网页也会刷新。中断时未收到结果的写操作需要核对后手动重试。

```sh
pnpm cli --help
pnpm cli list
```

CLI 可独立运行。默认情况下，CLI 和网页读写同一个 `~/AgentWeave` 仓库。若通过 `AGENTWEAVE_HOME` 指定其他仓库路径，要对两边使用相同的值。

运行 `pnpm typecheck` 检查类型，运行 `pnpm test` 验证业务流程。`pnpm format` 可格式化源码和文档。

## 构建公开 npm 安装包

```sh
pnpm run pack:all
npm install -g ./dist/agentweave-cli-*.tgz
agentweave ui
```

`@agentweave/cli` 安装包同时包含编译后的 CLI 和本地网页界面。也可以用 `pnpm run build` 构建全部包，再用 `pnpm run ui` 直接打开本地界面。

## 自动发布 npm 版本（独立版本）

GitHub Actions 检查通过后，Release Please 为各公开入口包独立创建或更新发布 PR。Core 和安装器跟踪各自的包目录，CLI 组件跟踪仓库根目录（覆盖随安装包发布的 Web UI 与内置适配器），并在发布 PR 中更新 `packages/cli/package.json`。

合并发布 PR 后，工作流会创建对应的 Git 标签（`core-v*`、`install-v*` 或 `cli-v*`）和 GitHub Release，再通过 GitHub OIDC 发布 npm 包。

| 提交消息示例                                         | 版本变化                       |
| ---------------------------------------------------- | ------------------------------ |
| `fix(cli): 修复参数处理`                             | 补丁版本，例如 `0.4.0 → 0.4.1` |
| `perf(core): 加快编译速度`                           | 补丁版本                       |
| `feat(install): 支持按插件筛选安装`                  | 小版本，例如 `0.1.0 → 0.2.0`   |
| `feat!: 调整分发接口` 或带 `BREAKING CHANGE:` 的提交 | 大版本，例如 `0.1.0 → 1.0.0`   |
| `docs:`、`chore:` 等常规维护                         | 跳过发版                       |

一次纳入多个提交时取最高的版本变化。使用 Squash Merge 时，把 PR 标题写成以上格式，并保留为最终提交的标题。自动创建的发布 PR 首次运行检查可能需要仓库维护者在 PR 页面点击批准工作流。

### 发布配置

为 `@agentweave/core`、`@agentweave/install` 和 `@agentweave/cli` 各自配置 GitHub Actions Trusted Publisher。owner 为 `bosens-China`，仓库为 `AgentWeave`，Workflow filename 为 `release.yml`，Environment name 留空，并授予 `npm publish` 权限。新包需先手工发布初始版本，再绑定 Trusted Publisher。GitHub 仓库也需允许 Actions 创建 PR，详见 [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)。

CI 使用 GitHub OIDC 授权。如果 npm 发布任务失败，先确认该版本是否已经出现在 npm；未发布时，在对应的 Actions 运行中重新运行失败的任务。

## 编辑和预览文档

运行 `npm run docs:dev` 后，打开 `http://127.0.0.1:10108`。文档改动会在本地预览里更新。`npm run docs:build` 将静态文件输出到 `apps/docs/dist`，可用 `npm run docs:preview` 查看构建结果。
