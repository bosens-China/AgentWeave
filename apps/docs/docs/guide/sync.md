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

运行 `agentweave status` 时，会同时展示跨平台同步状态以及已保存检查范围的漂移信息。多个 Agent 共用同一个位置时，预览会列出可能受影响的 Agent。每个平台仍写入自己的默认目录；客户端也可能从共享目录读取技能，因此未选择的平台也可能看到共享技能。同名技能内容不一致时，预览会提示检查实际加载的版本。

Pi 的全局指令始终分发到 `AGENTS.md`。如果同目录存在优先读取的 `AGENTS.override.md`，预览会提示指令可能不生效。该文件默认保留；用户可在网页同步预览中明确勾选删除，并在变更列表核对后应用。

Windsurf 的 MCP 同步写入 Devin 的用户配置。旧 Windsurf 配置中的服务仍可在「本机检查」查看和导入，预览也会提醒这些服务可能继续被 Devin 加载。

## 分发一个插件

选中插件后，勾选要使用它的平台。在预览中展开每个平台，可以看到哪些组件随包安装、哪些单独写入，以及哪些已复用或跳过。例如，插件带有 Skill `review` 和 MCP `docs` 时，Pi 可以从本地包加载 Skill，并从自己的 MCP 配置加载 `docs`。OpenClaw 只接收 Skill。

```sh
agentweave sync --target pi --target opencode plugin --resource plugin:review-kit
```

同名 Skill 会比较整个目录，包括脚本和执行权限。已有内容相同就复用。拆包遇到同名不同内容时，默认保留已有版本并继续分发其他组件。若整包安装会导致同名调用冲突，预览改为独立分发。Claude Code 的插件 Skill 可用 `/review-kit:review` 调用，同时保留单独的 `/review`。

要采用插件中的版本，先在预览里逐项选择，再检查新的覆盖位置。CLI 可以使用下面的命令。加上 `--apply` 后仍需确认。

```sh
agentweave sync opencode plugin --resource plugin:review-kit --prefer-component plugin:review-kit/skill:review
```

## 共享目录与卸载

例如，Codex 和 OpenCode 读到同一个 `~/.agents/skills/review` 时，本机检查只列一项，并显示两个来源平台。分发到能读取该目录的平台时，相同的 Skill 可以直接复用。不同位置提供同名异版时，预览列出路径，方便核对实际加载的版本。

共享 Skill 默认保留。确实要清理时，在预览中勾选共享清理，或在 CLI 使用 `--clean-shared`。清理插件已经提供的相同独立副本则使用 `--clean-duplicates`。应用前检查目标路径和受影响的平台。

从中央仓库删除插件后，对目标预览插件整类同步，可以看到哪些文件将移除、保留或恢复。

```sh
agentweave sync opencode plugin
```

AgentWeave 记录哪些组件由它新建、复用或覆盖。只有最后一个引用解除，且当前内容与分发记录一致时，才会清理受管组件或恢复覆盖前的版本。平台内置插件和用户后来编辑的文件默认保留。独立 MCP 使用的包内脚本按版本保存在 `~/.agentweave/runtime/`。卸载会保留运行缓存，其他平台仍可引用原版本。

各目标支持的交付方式和客户端验证范围见[支持的 Agent](../reference/agents.md)。
