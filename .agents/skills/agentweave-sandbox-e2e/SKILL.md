---
name: agentweave-sandbox-e2e
description: >-
  Run isolated sandbox end-to-end verification for AgentWeave CLI, Core,
  Installer, real codex-cli plugin installation, and real GitHub repository
  distribution without touching the developer's real home directory. Use before
  major releases or after changing sync/prune/inspect, protocol contracts,
  GitHub discovery, or platform adapters.
metadata:
  internal: true
---

# AgentWeave Isolated Sandbox E2E Playbook

在不动本机真实 `~/.agentweave`、`~/.codex`、`~/.cursor`、`~/.gemini`、`~/.pi` 的前提下，通过隔离沙盒验证打包后的真实产物（`node packages/cli/dist/cli.mjs` 与 `packages/{core,installer}/dist/`）。

## 1. 沙盒环境与目标隔离

- 新建独立临时目录 `$SANDBOX`，同时覆盖全部平台隔离环境变量：`HOME=$SANDBOX/home`、`USERPROFILE=$SANDBOX/home`、`AGENTWEAVE_HOME=$SANDBOX/agentweave`、`CODEX_HOME=$SANDBOX/home/.codex`、`PI_CODING_AGENT_DIR=$SANDBOX/home/.pi/agent`（漏配 `PI_CODING_AGENT_DIR` 可能导致 Pi 读写泄漏）。
- 在 `$SANDBOX/bin` 下放置最小模拟可执行文件（Windows 用 `.cmd`，POSIX 用 `chmod +x` 占位脚本）覆盖 `cursor`、`agy`（Antigravity 检测名是 `agy`，不是 `antigravity`）、`pi`（测试真机 Codex 时保留真实 `codex` 在 `PATH` 中，其余场景按需垫片），把 `$SANDBOX/bin` 前置到 `PATH`。
- 所有断言前先跑 `node packages/cli/dist/cli.mjs targets --json`，确认只命中沙盒内的预期目标。

## 2. 四组核心验证套件

1. **CLI 生命周期与账本瘦身**：
   - 预置旧版含 `backup`/`nativeMcp` 膨胀账本、未托管且正文等价的 `AGENTS.md`、以及 Codex `\\?\` 路径内置项。
   - 验证 `inspect --json` 零内置泄漏、零冗余 warnings；`sync --all --apply --yes --json` 将账本瘦身到 `<1 KB` 并原地包裹 `AGENTS.md`（无重复块）；`sync` 二次预览 `0` 变更。
   - 制造同平台多余插件 + 多余 MCP（尤其 Codex 共用 `config.toml`），验证 `prune --all --dry-run` 预览准确、`prune --all --apply --yes` 一次性清理成功（无哈希冲突）且保护 `builtin` 与软链接目标。
2. **Core / Installer / 真机 Codex 与前向兼容**：
   - 验证打包产物 `getCoreVersion()` 非 `0.0.0` 且能通过 `requiresCore` 校验。
   - 跑通 `agentweave-core build` + `pack` + `@agentweave/install` 在 Cursor/Antigravity/Pi 的安装/升级/卸载。
   - 若本机存在真实 `codex` CLI，在隔离 `CODEX_HOME` 下对真实 `codex-cli` 执行安装/重装/卸载冒烟，确认 `$schema: 1.0.0` 可被原生加载。
   - 构造高版本 `pending-cleanup.json`（v2）与 `agentweave-lock.json`（v2），验证安全跳过或清晰升级提示、不静默破坏。
   - 检查 `actions/release/action.yml` 的 bash/node 脚本与环境变量绑定（不直接把 `${{ inputs.* }}` 拼入 shell 代码）。
3. **真实 GitHub 仓库分发冒烟（按需联网）**：
   - 选 1 个大体积含插件仓库（如 `DeusData/codebase-memory-mcp`）验证稀疏部分克隆不超时、各端产物完整且二次 `sync` 为 0 变更。
   - 选 1 个多平台插件仓库（如 `dietrichgebert/ponytail`）验证无伪 `portable` 重复候选、Pi 保留扩展且无测试目录冗余，以及 `remove` + `prune --all --apply --yes` 彻底清净。
4. **差异分发策略与 AI-First DX 契约冒烟**：
   - 验证 `--json` 出错路径（非法参数、缺 `--yes`、重名冲突、资源不存在）均返回退出码 `1` 与纯 JSON `{ ok: false, error: { code, message, hint? } }`，且 `stderr` 无杂讯。
   - 验证 `create mcp ... --arg -y` 短横线参数、`plugin cleanup --json` 非交互默认 `dryRun: true`（不挂起），以及 `status` / `inspect` / `rules inspect` / `github preview` 默认精简输出与 `--raw` 还原。
   - 配置 `policy exclude` 与 `policy only`（含共享池 Skill 分流与未知平台警告），验证 `sync --all --apply --yes` 将允许平台分流至私有目录、`prune --all --apply --yes` 清理旧共享副本，且 `status --json` / `scan --json` / `inspect --json` 准确标记 `excluded` / `policyExcludedTargets`、`local.missing` 为空。
   - 验证 `github preview` + `github add <owner/repo> --yes --json`（Release 默认归档名与可读 ID `KIND:ID` 均稳定可用）。

## 3. 必做清理校验

- 验证结束后删除 `$SANDBOX`，断言临时目录残留数为 `0` 且 `git status` 未引入任何临时文件。
