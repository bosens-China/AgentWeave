# 《跨平台插件更新、本机发现与旧目录清理》PRD 评审报告（DX 与工程落地视角）

评审对象：[./PRD.md](./PRD.md)  
评审视角：开发者与终端用户体验（DX）、跨平台文件系统边界、现有代码库契约兼容性

## 总体结论

PRD 的主干方案（固定宿主插件入口链接 + 宿主扫描范围外的内容寻址快照 + 安装器与管理端统一入口解析）方向合理，能够解释并绕开 Windows 下宿主监听插件子目录导致整目录 `rename` 报 `EPERM` 的根因。

但结合现有代码实现与真实用户使用路径，**不建议按当前草案直接全量编码**。推进前有 **1 项必须前置完成的桌面端实机冒烟假设**、**4 个会导致存量不兼容或数据回退的阻塞问题**，以及 **3 处显著拉高复杂度却损伤 DX 的设计**。建议交叉评审确认以下收敛结论后再转入实施。

---

## 一、 编码前必须前置验证的假设（Gate 0）

PRD 第 10 节已将「实机验证」列在首位，建议明确将其作为**写共享快照代码前的硬门槛**，重点补齐以下两项桌面端验证：

1. **桌面宿主对 Junction / Symlink 入口的真实发现能力**
   - **现状缺口**：第 1 节仅验证了隔离环境下 `agy plugin list` CLI 能识别 Junction，尚未验证 **Antigravity 桌面端（`language_server.exe`）** 与 **Cursor 桌面端** 的插件扫描器。
   - **实际风险**：Node.js / Electron 应用若使用 `readdir(dir, { withFileTypes: true })` 且仅按 `entry.isDirectory()` 过滤（未兜底 `entry.isSymbolicLink()` + `stat()`，与本仓库 `packages/cli/src/adapters/plugin/plugins.ts:165` 现有问题相同），改为 Junction / Symlink 后插件在宿主界面会直接消失。
2. **含本地 stdio MCP 或运行期脚本插件的句柄占用与路径行为**
   - **实际风险**：宿主启动本地 stdio MCP 子进程时，Node.js / Python 默认会对脚本入口执行 `realpath`，子进程的工作目录或文件句柄将直接落在真实快照目录 `~/.agentweave/installed/.../<digest>/` 上。切换入口链接可保证新版写入成功，但旧 MCP 子进程退出前旧快照无法删除属于常态；同时需确认脚本通过 `__dirname` 读取包内相对资源时不受入口链接拆分影响。

---

## 二、 阻塞实施的 4 个工程与契约问题

以下问题若不在设计阶段锁死，会导致存量 GitHub 插件无法受益、双端混用数据丢失或违反仓库架构守门规则。

### 2.1 存量 `agentweave-build.json` 兼容与 Pi 双端重复注册（导致宿主重复加载）

- **代码定位**：
  - `packages/installer/src/execute.ts:50, 122`
  - `adapters/extended/pi/index.ts:137-145`
  - `adapters/extended/pi/runtime.ts:82, 214`
- **问题分析**：
  1. 终端用户执行 `npx @agentweave/install bosens-China/my-skills --all -y` 时，消费的是远程仓库**已发布**的 `agentweave-build.json`，其中 Antigravity / Cursor 的步骤已写死为 `{ "type": "copy-dir", "to": "..." }`，Pi 已写死为 `copy-dir` 到 `~/.pi/agent/agentweave-packages/{{pluginName}}` 加 `register-json-array`。若快照机制依赖新增 `BuildInstallStep` 类型或升级 `installApiVersion`，所有未重新构建发版的存量插件仓库均无法获得修复，且旧版 `npx` 缓存遇到新清单会直接报错中止。
  2. **现存双端割裂缺陷**：管理端同步 Pi 时写入带摘要目录 `agentweave-packages/<id>-<16位hash>` 并附带 `.agentweave-package.json`；独立安装器则写入无摘要目录 `agentweave-packages/<id>` 且无归属文件，`execute.ts:132` 仅按路径字符串相等去重。
- **触发步骤（宿主重复加载风险）**：
  1. 用户通过 Web / CLI 管理端同步插件 `yliu-skills` 到 Pi（`settings.json` 注册 `.../yliu-skills-<hash>`）。
  2. 用户执行 `npx @agentweave/install owner/yliu-skills -t pi -y`。
  3. `settings.json` 的 `packages` 数组被追加 `.../yliu-skills`，Pi 同时加载新旧两份同名插件，且管理端因缺少 `.agentweave-package.json` 无法回收独立安装器写入的副本。
- **建议解法与验收用例**：
  - **解法**：保持 `agentweave-build.json` 的 `installApiVersion: 1` 不变；由 `@agentweave/install` 在运行时识别指向平台插件入口的 `copy-dir`（及 Pi 的 `copy-dir` + `register-json-array`）并**透明升级为快照与配置替换策略**，两端统一 Pi 包归属元数据与 `settings.json` 同插件替换逻辑。
  - **验收用例**：拿现存 `v1/v2` 构建产物（不重新运行 `agentweave-core build`）直接执行新版 `@agentweave/install`，验证 Antigravity / Cursor 自动建链指向快照；在管理端同步与独立安装器交替安装同一 Pi 插件后，`settings.json` 中始终只有 1 条该插件的注册项。

### 2.2 中央仓库纳管后再次运行 `npx` 升级会被管理端静默降级（导致版本回退）

- **代码定位**：`packages/cli/src/adapters/plugin/native-delivery.ts:191-205`
- **问题分析**：
  现有 `native-delivery.ts:195` 判断是否需要弹出覆盖确认时，逻辑为 `if (old && old.origin !== 'reused') continue`——只要该插件曾由中央仓库同步过（账本中存在记录且 `origin` 为 `'created'` 或 `'replaced'`），管理端**不会核对当前平台上实际安装的摘要是否仍等于账本上次写入的 `old.hash`**。
- **触发步骤（静默回退/数据覆盖风险）**：
  1. 用户用 `npx` 安装插件 `foo v0.4.0`，在 Web「本机发现」导入中央仓库并执行过一次同步（账本记录 `hash = v0.4.0`）。
  2. 插件作者发布 `v0.5.0`，用户按 README 执行 `npx @agentweave/install owner/foo --all -y` 将平台升级至 `v0.5.0`。
  3. 用户后续打开 Web UI 点击全局同步，管理端不提示冲突，直接把平台上的 `v0.5.0` **静默覆盖降级回中央仓库里的 `v0.4.0`**。
- **建议解法与验收用例**：
  - **解法**：① `@agentweave/install` 检测到目标插件存在中央仓库同步账本时仍允许升级，但输出一行提示建议同步更新资源库副本；② 管理端 `native-delivery.ts` 规划 `overwrite` 时，必须校验平台当前实际摘要是否等于 `ledger.records.get(key).hash`，不一致时视为外部已更新/修改，进入冲突选择（`choices`）保护，默认保留平台当前版本，提供「重新导入到资源库」或「确认用中央仓库版本覆盖」。
  - **验收用例**：复现上述 3 步，`preview-sync` 必须将该插件标为外部已变更并跳过自动覆盖，不得静默生成降级写入计划。

### 2.3 跨进程共用锁与 `@agentweave/install` 零外部运行时依赖冲突

- **代码定位**：`packages/cli/src/adapters/files.ts:25, 304`、`AGENTS.md` 第 2 节
- **问题分析**：
  PRD 第 8 节要求安装、同步、卸载与清理共用同一把跨进程锁。但 `packages/cli` 目前使用第三方依赖 `proper-lockfile`（基于 `.lock` 目录及 `mtime` 轮询协议），而 `AGENTS.md` 明确规定 `@agentweave/install` 必须保持**零外部运行时依赖**，不能引入 `proper-lockfile`。若两端各自实现一套不兼容的锁文件格式，并发执行 `npx @agentweave/install` 与 Web 同步时将无法互斥。
- **建议解法与验收用例**：
  - **解法**：在 `@agentweave/protocol/node` 中实现统一的零依赖跨进程锁原语（原子 `mkdir` 或 `open('wx')` + 写入 `{ pid, createdAt }` + 进程存活检测与陈旧锁回收），`@agentweave/cli` 与 `@agentweave/install` 统一调用该实现。
  - **验收用例**：并发启动 `agentweave sync` 与 `npx @agentweave/install` 写入同一 `HOME`，验证后进入者等待锁释放后再读取最新入口状态，不发生交错切换或误删对方刚创建的快照。

### 2.4 Windows 链接权限限制、非原子切换与误跟随删除防线

- **问题分析**：
  1. **权限限制**：未开启「开发者模式」的普通 Windows 11 用户调用 `fs.symlink(target, path, 'dir')` 会直接报 `EPERM`；Windows 目录链接**必须固定使用 `'junction'`** 且目标路径必须为绝对路径，macOS / Linux 使用相对或绝对 `'dir'` symlink。
  2. **切换语义差异**：POSIX 下可用 `rename(tempSymlink, entrySymlink)` 原子替换符号链接；**Windows 下 Junction 带有目录属性，对已存在的 Junction 直接调用 `rename` 覆盖会报 `EPERM` / `EEXIST`**，必须走“核验新快照 → 移除旧 Junction 入口（仅移除重解析点本身）→ 立即建立新 Junction → 失败则回指旧快照”的显式恢复步骤，并将恢复信息提前落盘以防进程在两步之间中断。
  3. **误删防线**：操作入口链接时必须严格使用不跟随重解析点的删除原语，防止回滚或卸载时顺着链接清空真实快照目录。
- **建议验收用例**：
  - 在无管理员权限的 Windows 普通进程中连续执行 A → B → C 切换，注入“移除旧 Junction 后、创建新 Junction 前”异常，验证回滚后入口恢复指向旧快照，且下次命令启动时能自愈恢复。

---

## 三、 从 DX 与工程性价比出发建议裁剪或调整的 3 处设计

### 3.1 首版砍掉操作系统后台定时任务（`schtasks` / `launchd` / `systemd`）

- **问题位置**：PRD 第 8 节、第 11 节、第 12 节问题 5
- **DX 与安全信任隐患**：
  1. 一个用于安装 Agent 插件与 Markdown Skills 的 `npx` 工具向 Windows 任务计划程序或 macOS `~/Library/LaunchAgents` 注册持久化后台任务、并在用户目录释放独立常驻脚本，在 Windows 上极易触发 Defender / 企业 EDR 恶意持久化告警，在 macOS Ventura+ 会直接弹出系统通知**“后台项目已添加：允许在后台运行”**，严重损害开发者信任。
  2. 只执行过一次 `npx` 的用户若手动删除了插件目录，系统级定时任务会沦为无人回收的僵尸任务。
- **实际收益极低**：旧快照位于宿主插件目录之外，不会造成宿主重复识别，且常规插件体积仅数十至数百 KB。
- **建议调整**：首版**完全移除系统定时调度设计**，仅保留三层轻量回收：
  1. 切换完成后在当前命令内做短退避重试（如 150ms / 400ms 重试 2 次）；
  2. **顺手静默回收（Opportunistic GC）**：下次执行任意 `@agentweave/install` 命令（含装其他插件或同版本重跑）或 `@agentweave/cli` 同步/卸载写操作时，持锁顺手清理待回收账本中已解除占用的旧快照；
  3. 提供手动 `npx @agentweave/install cleanup` 与管理端对应清理入口。

### 3.2 取消磁盘文件级只读权限（`chmod 0444`），归属元数据外置并忽略运行期副产物

- **问题位置**：PRD 第 4 节、第 6 节、第 12 节问题 3～4
- **实际隐患**：
  1. **Windows 自锁坑**：在 Windows 上对快照文件执行 `chmod 0o444` 会设置 `FILE_ATTRIBUTE_READONLY`，导致后续 Node.js `fs.rm` 回收旧快照时即便无进程占用也会报 `EPERM` / `EACCES`。
  2. **运行期副产物误报冲突**：包含 Python 或脚本工具的 Skill / Hook 在宿主运行期常会在包内生成 `__pycache__/*.pyc`，macOS 访达浏览会生成 `.DS_Store`。若设为只读可能破坏脚本运行；若不忽略此类副产物，用户执行 `npx @agentweave/install <repo> -y` 升级时会因 `.pyc` 被误判为“用户手改了已安装目录”而报错中断，破坏一键更新体验。
  3. **元数据污染摘要**：若把归属标记塞进快照产物目录内部（如 Pi 现有的 `.agentweave-package.json`），读取和导入时处处需要剥离标记文件，还可能触发部分宿主的严格目录校验。
- **建议调整**：
  - 快照文件保持常规读写权限，仅在 Web「本机发现」详情中以只读视图展示并引导「导入到资源库后编辑」。
  - 计算已安装快照完整性时忽略 `.DS_Store`、`Thumbs.db`、`__pycache__/`、`*.pyc` 等系统与运行时副产物。
  - 将单快照归属元数据外置在同级路径（如 `~/.agentweave/installed/<targetKey>/<pluginName>/<digest>.meta.json`，记录 `targetId`、`targetRoot`、`entryPath`、`pluginName`、`digest`、`installedBy`），既不污染产物目录，又能在全局状态文件损坏时结合入口 `realpath` 无损恢复识别。

### 3.3 首次迁移历史普通目录受阻时，不做“原地逐文件混合覆盖”

- **问题位置**：PRD 第 9 节、第 12 节问题 2
- **实际隐患**：
  历史普通目录迁移为入口链接是**一次性过渡成本**（迁移成功一次后，后续更新均走入口切链）。若为覆盖“首次迁移时宿主恰好打开”这一一次性场景而实现原地逐文件备份覆盖，在 Windows 宿主持有句柄时极易在删除或覆盖中途失败，且回滚同样可能受阻，最终把原本可用的旧插件目录破坏为“半新半旧”的撕裂状态。
- **建议调整**：
  - 对支持入口链接的平台（如实机确认后的 Antigravity、Cursor），首次迁移旧普通目录若遇 `EPERM`，**直接保留原目录不动并给出明确提示**：“检测到历史普通插件目录正被 Antigravity 占用，首次升级为热更新结构需先关闭一次 Antigravity 后重试（仅需一次，后续支持运行中直接更新）”。
  - 仅当 Gate 0 实机验证证明某内置平台**彻底不支持入口链接**时，才为该平台单独设计真实目录写入方案。

---

## 四、 管理端链路适配清单与细节修正

1. **Web ↔ CLI 1:1 对齐的 `cleanup` 落点（遵循 `AGENTS.md` 第 3 节）**
   - 大多数情况下待清理残留为 0 项，不建议在 Web 侧边栏新增独立路由或一级菜单。
   - **建议落点**：Web 端在同步等写操作时后台顺手静默回收；仅当存在被占用未清完的残留快照或异常断链时，在「平台」页对应平台卡片展示轻量状态提示与「预览并清理」弹窗操作；管理型 CLI 对齐提供 `agentweave plugin cleanup [-t <target>...] [--dry-run] [--yes] [--json]`，与 Web 共用同一后端 action。
2. **现有扫描、文件查看与规则检查链路必须同步修改的卡点**
   - `packages/cli/src/adapters/plugin/plugins.ts:165`：`readInventory` 不能只认 `entry.isDirectory()`，需对 `entry.isSymbolicLink()` 走托管入口核验（校验链接目标落在该平台受管快照根目录内且 `.meta.json` 归属匹配；未知外部链接与断链单独标记警告，不静默忽略）。
   - `packages/cli/src/adapters/files.ts:176` 与 `packages/cli/src/service/scan.ts:195-212`：`assertParents` 与 `pluginFiles` 目前遇到符号链接插件根目录会直接抛错（`同步路径经过了符号链接或非目录` / `lstat().isDirectory() === false`），需允许**插件入口本身**为已通过归属核验的托管链接，同时继续拒绝快照内部出现任何嵌套链接。
   - **规则检查防误删**：`/instructions-inspect`（`inspect-target-instructions`）遇到托管入口**断链**时，不得将其判定为「已卸载·残留」并引导用户一键清理规则区块，应提示插件入口异常待修复。
3. **同一平台多安装根目录隔离**
   - `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 或 Antigravity 新旧根目录（`.gemini/config` vs `.gemini/antigravity`）变化时，快照目录建议采用 `<targetId>-<targetRoot短hash>` 作为 `<targetKey>`，天然避免同一平台不同根目录共用快照或误清理。
4. **文档笔误**
   - `PRD.md` 第 3 行日期写成了 `2026-12-15`，修订时需更正为当前实际日期。

---

## 五、 PRD 第 12 节待决问题的推荐拍板方案

供交叉评审逐条核对：

| 编号 | 待决问题 | 推荐默认方案 | 核心理由 |
| --- | --- | --- | --- |
| 1 | 入口切换适用条件与生效提示 | 宿主无法主动回调加载状态时，不展示警告态噪音，统一诚实提示“已更新文件（运行中的会话可能需新开对话或重载窗口后生效）”；仅以“入口已不再指向该快照且系统允许删除”作为回收判据 | 桌面/终端宿主无外部热重载确认接口，强行做三态告警只会制造常态化假警告 |
| 2 | 首次迁移被占用处理 | 保留原普通目录不动，明确提示关闭宿主重试一次（说明仅首次结构升级需要）；不做原地逐文件混合覆盖 | 一次性迁移成本不值得引入高风险的半更新撕裂状态 |
| 3 | 独立安装器状态边界与防丢失 | 在 `~/.agentweave/installed/` 维护轻量状态索引 + 每个快照外侧同级 `<digest>.meta.json`；索引损坏或丢失时通过平台入口 `realpath` 与 `.meta.json` 双向校验恢复识别，无法核验的不删 | 兼顾跨进程识别、零产物目录污染与索引损坏后的自愈能力 |
| 4 | 编辑方式与双端管理权 | 磁盘不设 `0444` 只读，Web 本机发现只读查看并引导导入编辑；`npx` 允许升级已导入插件并给出提示，管理端 `native-delivery.ts` 补齐 `ledger.hash` 比对防止静默降级覆盖 | 避免 Windows 只读文件删除 `EPERM` 与双端混用时的静默版本回退 |
| 5 | 清理任务生命周期 | **首版不做系统级定时任务与离线常驻清理程序**；采用“当场短重试 + 下次任意写命令顺手静默 GC + 手动 `cleanup` 子命令” | 消除杀软误报与 macOS 后台权限弹窗，大幅降低跨平台维护复杂度 |
| 6 | 多平台失败与退出码 | 单平台失败继续执行其余独立目标并汇总结果；任一目标**更新未完成**时返回非零退出码（`1`）；若**所有目标新版均已切换生效、仅剩旧快照占用待清理**，返回退出码 `0` 并在终端与 `--json` 中标记 `cleanupPending` | 保证 `--all -y` 在宿主运行中成功更新后不会因旧目录暂未释放而向用户或脚本误报安装失败 |
