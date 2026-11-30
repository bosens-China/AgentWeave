# 同步资源

AgentWeave 以中央仓库为基准，对齐本机 Agent 的用户级全局配置。编辑或删除中央资源时，改动只保存到中央仓库。向目标应用改动需要单独执行同步。

## 分发单项或批量资源

在 Web 界面的「中央仓库」中，可以直接查看每项资源在各已安装平台上的同步状态（已同步、有差异、未安装或检查失败）：

- 点击某项资源的「分发」按钮或对应的平台状态标签，可在一个弹窗内勾选一个或多个目标平台，实时预览变更后一键应用。
- 勾选多项资源后，可点击「批量分发」；也可以点击右上角「全量分发」将当前分类或全部中央资源分发到多个平台。
- 打开插件详情抽屉后，可以浏览插件目录骨架与文件，也可以单独分发其中的 Skill 或 MCP。

在侧边栏「平台」下选择具体 Agent，可以按「待同步 / 已同步 / 全部」和资源分类筛选，并一键「分发待同步」资源到该平台。

下面的命令预览把 `review` 分发给 Claude Code，第二条在终端确认后应用；也支持使用 `--all` 或多个 `--target` 一次性分发到多个平台。

```sh
agentweave sync claude skill --resource skill:review
agentweave sync claude skill --resource skill:review --apply
agentweave sync --all --apply
agentweave sync --target cursor --target codex skill --apply
```

## 对齐整类资源（CLI）

在 CLI 中执行整类同步（不传 `--resource`）时，会将目标平台的该类配置完整对齐到中央仓库。预览会列出新增、覆盖和删除，用户确认后才改动目标配置。

例如，Claude Code 的 Skills 已纳入同步，你后来又手动装了一个中央仓库里没有的 Skill。下次整类同步会把该 Skill 列为待删除项。想保留它时，可以先从本机导入中央仓库，再重新预览。

以下命令先保存 Claude Code 的全局 Skills 检查范围（供 `agentweave status` 漂移检查使用），再预览并应用整类同步。

```sh
agentweave profile claude skill
agentweave sync claude skill
agentweave sync claude skill --apply
```

运行 `agentweave status` 时，会同时展示跨平台同步状态以及已保存检查范围的漂移信息。多个 Agent 共用同一个位置时，预览会列出可能受影响的 Agent。

## 同步完整插件

整类同步会保留平台自带的插件。单项分发遇到目标的同名内置插件时，预览会注明保留原因。目标平台的安装来源决定这项保护，中央仓库的自定义标签不影响其他平台上的普通插件。

AgentWeave 按 Codex 插件结构解析资源。分发到其他 Agent 时，会转换可用的插件组件，并在预览中列出无法转换的组件。如果目标加载的插件已提供同一份 Skill 或 MCP，整类同步会在预览中列出需要清理的独立副本。目标仅支持 Skills 或 MCP 时，可以选择相应类别，单独分发插件中的组件。完整插件和独立组件的支持情况见[支持的 Agent](../reference/agents.md)。
