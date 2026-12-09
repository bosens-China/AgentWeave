# @agentweave/adapter-pi

AgentWeave 官方维护的 Pi 适配器。安装后通过平台插件机制接入 Pi，支持部分插件组件（`pluginSupport: "partial"`）。

- **独立 Skills**：接入共享技能池 `~/.agents/skills`（同时检测 `~/.pi/agent/skills` 私有副本）
- **全局指令**：以 `<!-- agentweave:start --> ... <!-- agentweave:end -->` 区块写入 `~/.pi/agent/AGENTS.md`
- **插件（部分支持）**：
  - 插件中的 **Skills** 转为 Pi 本地包写入 `~/.pi/agent/agentweave-packages/`，并注册到 `~/.pi/agent/settings.json`
  - 插件中的 **MCP** 不支持随 Pi 包加载，自动由 AgentWeave 核心按 `parent` 拆包写入 `~/.pi/agent/mcp.json`（随插件最新版同步更新或清理）

## 安装与卸载

```sh
agentweave adapter add @agentweave/adapter-pi
agentweave adapter list
agentweave adapter remove pi
```

从仓库根目录运行 `agentweave adapter add ./packages/adapter-pi`，可以安装本地源码。
