# 已知问题

## MCP 配置仍待验证的兼容范围

- Antigravity 普通 MCP 配置中的环境变量引用展开方式尚未确认；连接、鉴权和启动结果需要在目标应用中验证。[Antigravity MCP](https://antigravity.google/docs/mcp)
- 包含 `${workspaceFolder}` 等 Cursor 专属路径变量的条目会保留在原文件中，暂不转换为其他平台配置。[Cursor MCP](https://prod.cursor.com/docs/mcp)
- OpenClaw 支持通过 `mcp.servers` 配置服务。AgentWeave 目前未接入其 MCP 分发。OpenClaw 全局配置使用 JSON5，可以拆成多个文件，写入还需要兼容已安装版本的 Gateway 配置校验。[OpenClaw MCP](https://docs.openclaw.ai/tools/mcp) · [OpenClaw 配置](https://docs.openclaw.ai/gateway/configuration)
