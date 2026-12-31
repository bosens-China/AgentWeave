# Changelog

## [2.3.0](https://github.com/bosens-China/AgentWeave/compare/cli-v2.2.0...cli-v2.3.0) (2026-12-31)


### Features

* **cli:** 后台守护升级为自适应轮询与锁屏休眠自动暂停 ([53ee2f7](https://github.com/bosens-China/AgentWeave/commit/53ee2f7716e1065e0588e78301c7d2a582ed715a))

## [2.2.0](https://github.com/bosens-China/AgentWeave/compare/cli-v2.1.1...cli-v2.2.0) (2026-12-31)


### Features

* **cli:** remote config 支持 allow-secrets 持久化并加固单测超时 ([2be9703](https://github.com/bosens-China/AgentWeave/commit/2be970373a8a6f599f08a447c4a44f4ce58e7d44))

## [2.1.1](https://github.com/bosens-China/AgentWeave/compare/cli-v2.1.0...cli-v2.1.1) (2026-12-31)


### Bug Fixes

* **cli:** 修复 fnm 临时软链接写入开机自启与 launchd 日志双写 ([2cc21dd](https://github.com/bosens-China/AgentWeave/commit/2cc21dda85c98a9eb553024cb04faa4ea8d2f271))

## [2.1.0](https://github.com/bosens-China/AgentWeave/compare/cli-v2.0.0...cli-v2.1.0) (2026-12-31)


### Features

* **cli:** 加固跨设备同步守护、开机自启 PATH、跨系统 MCP 保险分发与 remote config ([d9fd73e](https://github.com/bosens-China/AgentWeave/commit/d9fd73e0b48c0d694a2f553ed007051e259ef623))
* **cli:** 新增可选跨设备 Git 同步、后台轮询守护、原生通知与 self-update 自更新 ([985434e](https://github.com/bosens-China/AgentWeave/commit/985434ee49ccfd8a993a26c7103963b2ed33cd50))

## [2.0.0](https://github.com/bosens-China/AgentWeave/compare/cli-v1.2.1...cli-v2.0.0) (2026-12-29)


### ⚠ BREAKING CHANGES

* **cli:** 移除管理端 CLI 的 scan、source（files/read/save）、create、save、profile 与 distribute 命令及相关参数（已附带迁移 hint，分别由 inspect、policy、rules set/import、build+sync 或直接维护 ~/AgentWeave/store/ 替代），并移除旧版 codex/ 目录与 repository.sqlite 仓库自动迁移逻辑。

### Features

* **cli:** inspect 新增全局 Hooks 盘点、插件能力落差与桌面端 PATH 体检 ([bf19fd2](https://github.com/bosens-China/AgentWeave/commit/bf19fd2175317e4f0fde7fd0159ae32b91ddd520))
* **cli:** sync 强制规范化技能软链接并升级 rules inspect 全景常驻规则盘点 ([01ec9b2](https://github.com/bosens-China/AgentWeave/commit/01ec9b2932338a11046779bfeda52f6e3eed80cf))
* **cli:** 精简冗余管理命令并移除旧版仓库自动迁移 ([6161d2a](https://github.com/bosens-China/AgentWeave/commit/6161d2a45bdb2fcfb61e9703d22ad5daee70565f))

## [1.2.1](https://github.com/bosens-China/AgentWeave/compare/cli-v1.2.0...cli-v1.2.1) (2026-12-28)


### Bug Fixes

* **core:** 构建期校验 SKILL.md 的 YAML 元数据与 description 1024 字符上限 ([1456d3c](https://github.com/bosens-China/AgentWeave/commit/1456d3cd57348fd67727ee4c0c6cf2ec4601ac51))

## [1.2.0](https://github.com/bosens-China/AgentWeave/compare/cli-v1.1.0...cli-v1.2.0) (2026-12-27)


### Features

* **cli:** 优化 AI-First 体验、结构化 JSON 错误、默认精简输出与策略状态感知 ([49c8bfd](https://github.com/bosens-China/AgentWeave/commit/49c8bfd39f0c5963bd1ea39298ec32cf1b19ffc4))
* **protocol:** 补充策略排除状态与盘点软链接及排除目标元数据字段 ([f80c6f7](https://github.com/bosens-China/AgentWeave/commit/f80c6f7a63f47e07722ce910943936bac3ee1064))

## [1.1.0](https://github.com/bosens-China/AgentWeave/compare/cli-v1.0.0...cli-v1.1.0) (2026-12-27)


### Features

* **cli:** 支持基于 sync-policy.json 的差异分发策略与共享技能池自动分流 ([9a3579b](https://github.com/bosens-China/AgentWeave/commit/9a3579b35f8c89f7d179240f8418d85e4f386083))


### Bug Fixes

* **cli:** 修复 Codex 空缓存目录清理与同名插件 Release 归档发现 ([27fcc62](https://github.com/bosens-China/AgentWeave/commit/27fcc623fb29d3088c0c8e835d720464fe785835))

## [1.0.0](https://github.com/bosens-China/AgentWeave/compare/cli-v0.12.1...cli-v1.0.0) (2026-12-26)


### ⚠ BREAKING CHANGES

* **cli:** 移除 agentweave ui / serve 命令及本地 Web UI，不再保留旧版 sync 冲突拦截与 distribution 账本中的全量 base64 备份机制。

### Features

* **cli:** 移除 Web UI 转为 AI-First CLI，重构 inspect/sync/prune 三原语与轻量账本 ([c362e84](https://github.com/bosens-China/AgentWeave/commit/c362e8442896127be0d99e3065343e0ca06be8c1))
* **core:** 冻结 1.0 外部标准协议基线并加固打包版本与锁文件前向兼容 ([78d5636](https://github.com/bosens-China/AgentWeave/commit/78d5636fa712524bb6698b18513421313c9ef48b))


### Bug Fixes

* **cli:** 修复 Windows 路径规范化、Pi 多清单重复发现与 GitHub 大仓稀疏拉取 ([770c1fa](https://github.com/bosens-China/AgentWeave/commit/770c1fac93304658834d51bc049c24102d040c5e))

## [0.12.1](https://github.com/bosens-China/AgentWeave/compare/cli-v0.12.0...cli-v0.12.1) (2026-12-25)


### Bug Fixes

* **cli:** 对齐非 Codex MCP 编码、多平台插件转换与分发账本压缩自愈 ([f96b70c](https://github.com/bosens-China/AgentWeave/commit/f96b70cab4b1feebbb74fa53766f4c6f53ee59ae))
* **cli:** 归一化导入时宽进兼容 Codex 1.x $schema 并对齐 1.0.0 写出校验 ([887e197](https://github.com/bosens-China/AgentWeave/commit/887e1976187763415218d27fe6474500bf8fa00e))
* **core:** 将 Codex 插件与 MCP 输出 $schema 改回 1.0.0 以匹配官方客户端白名单 ([4b2af00](https://github.com/bosens-China/AgentWeave/commit/4b2af0078662e7259aa8d3c287f506ade3e61558))
* **core:** 省略非 Codex stdio envVars 透传、修正多平台插件提取与 Cursor/Pi 打包 ([c6c0601](https://github.com/bosens-China/AgentWeave/commit/c6c0601ee93751dd435cefcc1a929075a104ac5a))

## [0.12.0](https://github.com/bosens-China/AgentWeave/compare/cli-v0.11.2...cli-v0.12.0) (2026-12-24)


### Features

* 支持 Release 归档按内容去重打包与消费端透明展开 ([c3e9619](https://github.com/bosens-China/AgentWeave/commit/c3e961960600fb25f5ae10b66cae5912121a5596))

## [0.11.2](https://github.com/bosens-China/AgentWeave/compare/cli-v0.11.1...cli-v0.11.2) (2026-12-23)


### Bug Fixes

* **cli:** 保护与插件同名的共享 Skill 并限制重复副本清理范围 ([12e1b99](https://github.com/bosens-China/AgentWeave/commit/12e1b9937cd36282b7567bf211b2fdd4d8a53839))
* 修复 Codex 子智能体转换并保护升级和卸载时的用户文件 ([77a31eb](https://github.com/bosens-China/AgentWeave/commit/77a31eb32be20f895316b9f7bf75f227f86db38b))

## [0.11.1](https://github.com/bosens-China/AgentWeave/compare/cli-v0.11.0...cli-v0.11.1) (2026-12-23)


### Bug Fixes

* **cli:** 对齐 Pi MCP 编码与投影比对并跨平台屏蔽 Codex 内置 computer-use ([8509d33](https://github.com/bosens-China/AgentWeave/commit/8509d33895769bb6447cbb520d9a3d81e150b4e5))
* **core:** 校验 Pi MCP 名称并省略 stdio 同名环境变量透传 ([0b28034](https://github.com/bosens-China/AgentWeave/commit/0b280343ca7124fa306de6aa2de8c270eb5f40fb))

## [0.11.0](https://github.com/bosens-China/AgentWeave/compare/cli-v0.10.2...cli-v0.11.0) (2026-12-23)


### Features

* **adapters:** 对齐五大官方平台协议规范并支持 Pi 环境变量与 Codex 受管子智能体 ([feca9f2](https://github.com/bosens-China/AgentWeave/commit/feca9f2f575b8097955c2f9bcf572aa47f6134eb))
* **cli:** 支持 Codex 子智能体受管同步、反向无损还原、Skill 撞名治理与三端步骤进度 ([de53416](https://github.com/bosens-China/AgentWeave/commit/de534161b65b5f722b070869ec3029898e2926f3))
* **core:** 支持 Codex 1.1.0 协议与 TOML 子智能体编译、Claude 插件数据目录映射与 Hooks 别名逆还原 ([0bcb46a](https://github.com/bosens-China/AgentWeave/commit/0bcb46a37687b5837465fb2e9eb17e3143767137))
* **protocol:** 新增统一进度事件、Skill 撞名冲突与 Codex 受管子智能体契约 ([07b8203](https://github.com/bosens-China/AgentWeave/commit/07b82038da5e7496398c4b600598fd9b93e5ba22))

## [0.10.2](https://github.com/bosens-China/AgentWeave/compare/cli-v0.10.1...cli-v0.10.2) (2026-12-17)


### Bug Fixes

* **cli:** 管理端同步迁出暂存目录并补齐改名占用与跨盘回退 ([56c41b5](https://github.com/bosens-China/AgentWeave/commit/56c41b597876a8b16d2c4b47917fea73cdaf5457))
* **protocol:** 迁出插件暂存目录至宿主监控区外并补充改名重试与残留清理 ([8681dca](https://github.com/bosens-China/AgentWeave/commit/8681dca1b7d41d526291d8ed239f5fe0bce8511e))

## [0.10.1](https://github.com/bosens-China/AgentWeave/compare/cli-v0.10.0...cli-v0.10.1) (2026-12-17)


### Bug Fixes

* **adapters:** 区分只读状态探测与卸载模式并移除 Pi 自动适配构建警告 ([5a27f2c](https://github.com/bosens-China/AgentWeave/commit/5a27f2c9921c83503a727aa50598dc760fd62e6e))
* **core:** 开启规则自动回退时不再输出构建期将来时警告 ([239342a](https://github.com/bosens-China/AgentWeave/commit/239342a1bc0ceba2c7109ad770a48fcea3cb8cd9))

## [0.10.0](https://github.com/bosens-China/AgentWeave/compare/cli-v0.9.0...cli-v0.10.0) (2026-12-16)


### Features

* **cli:** 对齐聚合构建与 update 命令、静态提示及 Release 快照去重 ([23039b8](https://github.com/bosens-China/AgentWeave/commit/23039b85b7ee00877b3944fb09542cfbaa383492))
* **core:** 支持多仓库标准插件与纯 Skills 仓构建期聚合、锁文件与 Release 快照 ([34a48ae](https://github.com/bosens-China/AgentWeave/commit/34a48ae8fb32fa740f0d7afeac1495cfc9350ce5))
* **protocol:** 新增多仓聚合配置、锁文件与协议版本类型定义 ([8a21de6](https://github.com/bosens-China/AgentWeave/commit/8a21de6fc4743fafe8cfd9c9d1ef6f3fcd5d6a95))

## [0.9.0](https://github.com/bosens-China/AgentWeave/compare/cli-v0.8.0...cli-v0.9.0) (2026-12-15)


### Features

* **cli:** 支持管理端原地增量同步、双端保护、未核验链接识别与插件残留清理 ([dbd6326](https://github.com/bosens-China/AgentWeave/commit/dbd6326e19df1511e5c785e4f3206d2f78004c5c))
* **protocol:** 新增跨进程写入锁、原地增量同步与插件残留清理 ([08b6848](https://github.com/bosens-China/AgentWeave/commit/08b6848d0b0cfb06037b31e1073e1da09b316ae3))


### Bug Fixes

* **pi:** 为独立安装器写入归属标记并在管理端接管后自动清理旧目录 ([42c070a](https://github.com/bosens-China/AgentWeave/commit/42c070a0e15faf3273534848235210c2e04ae5fa))

## [0.8.0](https://github.com/bosens-China/AgentWeave/compare/cli-v0.7.0...cli-v0.8.0) (2026-12-15)


### Features

* **cli:** 支持插件无损导入、语义比较和规则区块同步 ([9e5bc1d](https://github.com/bosens-China/AgentWeave/commit/9e5bc1d9743196dc65d030ed5744f72e23bedae7))
* **core,adapters:** 支持跨平台规则、子智能体、Hooks 工具别名和插件数据目录提示 ([b03ec54](https://github.com/bosens-China/AgentWeave/commit/b03ec54acc9a015a3e66af4890e3986d9e449756))


### Bug Fixes

* **protocol,install,cli:** 修复 Windows 跨平台原生 CLI 执行与 Codex 插件安装兼容 ([113b2c5](https://github.com/bosens-China/AgentWeave/commit/113b2c55e37c993dfa26846fe634d8f4479a8eb6))


### Performance Improvements

* **protocol,cli,web:** 瘦身扫描与总览大载荷并支持插件文件按需加载 ([908783c](https://github.com/bosens-China/AgentWeave/commit/908783c7e6afe819d31a85e64c96afd354fe7227))

## [0.7.0](https://github.com/bosens-China/AgentWeave/compare/cli-v0.6.0...cli-v0.7.0) (2026-12-11)


### Features

* **plugin:** 补齐官方插件展示元信息、图标并排除发版元数据 ([1a9c6a6](https://github.com/bosens-China/AgentWeave/commit/1a9c6a697268eec204505e6589ede565ca81e00c))

## [0.6.0](https://github.com/bosens-China/AgentWeave/compare/cli-v0.5.1...cli-v0.6.0) (2026-12-11)


### Features

* **cli,web:** 新增平台全局规则检查、残留扫描清理与暗黑模式适配 ([8f07ca4](https://github.com/bosens-China/AgentWeave/commit/8f07ca40c248b32374bf08afbd0ccdec921a99f0))
* **core:** 收紧插件约定目录并支持 Cursor 注释指令与全局规则区块降级 ([84803ee](https://github.com/bosens-China/AgentWeave/commit/84803eed2fafc460f400e1209b0b353dd6da6c64))
* **protocol,adapters:** 统一官方平台适配器注册表与规则区块卸载协议 ([967f113](https://github.com/bosens-China/AgentWeave/commit/967f11377ec2e6acc81756622c59b08d95df4f08))

## [0.5.1](https://github.com/bosens-China/AgentWeave/compare/cli-v0.5.0...cli-v0.5.1) (2026-12-10)


### Bug Fixes

* **adapter-pi:** 支持选择性删除同步与 ~/ 路径展开 ([ce617fb](https://github.com/bosens-China/AgentWeave/commit/ce617fb025c7bd11f9379d40f19ceebe1d99ad21))
* **cli:** 加固 npm 适配器安装并修复 /plugins 刷新 404、GitHub Release 探测与非核心冲突直导 ([0984190](https://github.com/bosens-China/AgentWeave/commit/09841905dd0fcbde52f3b50c41ddcb38bc79e553))
* **core:** 统一 tar 归档码点排序并拒绝路径中的换行符 ([9e2707b](https://github.com/bosens-China/AgentWeave/commit/9e2707b0f943512702fbdd03c5a3048e582a02f6))
* **web:** 避免同步应用期间重复预览、修正弹窗重挂载并清理废弃界面组件 ([a2193d9](https://github.com/bosens-China/AgentWeave/commit/a2193d9e913c3718ce9634c8d9a206a636111dbe))

## [0.5.0](https://github.com/bosens-China/AgentWeave/compare/cli-v0.4.0...cli-v0.5.0) (2026-12-10)


### Features

* **adapter-pi:** 将 Pi 适配器独立为 @agentweave/adapter-pi 包 ([9776f0d](https://github.com/bosens-China/AgentWeave/commit/9776f0dadcb515895b276da02a34d4029c9a92e7))
* **cli:** 解耦插件与独立资源同步链路并升级 GitHub Releases 与双类扫描导入 ([d65e447](https://github.com/bosens-China/AgentWeave/commit/d65e447e3690ab1e6de29f51230789a8643aa575))
* **protocol,core,install:** 完善协议版本校验、原子构建与安装回滚 ([1ea4019](https://github.com/bosens-China/AgentWeave/commit/1ea4019c7786c8b9b68eb6fa6bd871885665b189))
* **protocol,core,install:** 支持三模式分发协议与 GitHub Releases 归档打包安装 ([af6d604](https://github.com/bosens-China/AgentWeave/commit/af6d6040880abfe90c359358793006c47a69798a))
* **web:** 拆分插件独立菜单、升级 GitHub 与适配器管理并优化导入提示 ([b7ae2f1](https://github.com/bosens-China/AgentWeave/commit/b7ae2f1d9efc0c3cccb1765190416259547f206b))
* 使用 WebSocket 连接本地网页并推送仓库变更 ([2dcad47](https://github.com/bosens-China/AgentWeave/commit/2dcad476f550fb76633bbb9c626353a8e0a24cda))
* 完善 MCP 适配与同步状态预览 ([df233a8](https://github.com/bosens-China/AgentWeave/commit/df233a84158a9a1b57659145744b2c3941a26c56))
* 完善资源导入和同步管理 ([6b6ad78](https://github.com/bosens-China/AgentWeave/commit/6b6ad789a2d2405fddf88652b93449a6afb9d340))
* 扩展适配器与资源管理能力 ([666d21c](https://github.com/bosens-China/AgentWeave/commit/666d21cb5b407f8be440bfa1a14ac5ea6866c596))
* 支持对齐式分发、插件优先级与状态提示 ([9ff8155](https://github.com/bosens-China/AgentWeave/commit/9ff8155f3d8609ca3c999574a9851d918f35233f))
* 支持跨平台插件分发并对齐 CLI 与网页的资源管理 ([17cae9b](https://github.com/bosens-China/AgentWeave/commit/17cae9bdde4eb0322c495680ba5a72d26c7bdc8b))
* 重构中央仓库工作台并强化导入与同步 ([d572aea](https://github.com/bosens-China/AgentWeave/commit/d572aead8a3dbd2bc85f157b8bfda9593d12cf6f))
* 重构桌面风格 UI、增强跨平台同步状态与 CLI 批量分发 ([d048e63](https://github.com/bosens-China/AgentWeave/commit/d048e6381fd4c1054356879f148d57b899df25b6))


### Bug Fixes

* **cli:** 瘦身中央仓库索引文件并区分插件非核心差异提示 ([4969107](https://github.com/bosens-China/AgentWeave/commit/49691075e540ec729288cb502a56151deb97be71))
* 修复嵌套操作锁冲突 ([cc0a91c](https://github.com/bosens-China/AgentWeave/commit/cc0a91c7d631ac2002b13dbfb62bc1f50124f1b8))

## [0.4.0](https://github.com/bosens-China/AgentWeave/compare/v0.3.0...v0.4.0) (2026-12-01)


### Features

* 完善 MCP 适配与同步状态预览 ([df233a8](https://github.com/bosens-China/AgentWeave/commit/df233a84158a9a1b57659145744b2c3941a26c56))

## [0.3.0](https://github.com/bosens-China/AgentWeave/compare/v0.2.0...v0.3.0) (2026-12-01)


### Features

* 使用 WebSocket 连接本地网页并推送仓库变更 ([2dcad47](https://github.com/bosens-China/AgentWeave/commit/2dcad476f550fb76633bbb9c626353a8e0a24cda))
* 支持跨平台插件分发并对齐 CLI 与网页的资源管理 ([17cae9b](https://github.com/bosens-China/AgentWeave/commit/17cae9bdde4eb0322c495680ba5a72d26c7bdc8b))

## [0.2.0](https://github.com/bosens-China/AgentWeave/compare/v0.1.0...v0.2.0) (2026-11-30)


### Features

* 完善资源导入和同步管理 ([6b6ad78](https://github.com/bosens-China/AgentWeave/commit/6b6ad789a2d2405fddf88652b93449a6afb9d340))
* 支持对齐式分发、插件优先级与状态提示 ([9ff8155](https://github.com/bosens-China/AgentWeave/commit/9ff8155f3d8609ca3c999574a9851d918f35233f))
* 重构中央仓库工作台并强化导入与同步 ([d572aea](https://github.com/bosens-China/AgentWeave/commit/d572aead8a3dbd2bc85f157b8bfda9593d12cf6f))
* 重构桌面风格 UI、增强跨平台同步状态与 CLI 批量分发 ([d048e63](https://github.com/bosens-China/AgentWeave/commit/d048e6381fd4c1054356879f148d57b899df25b6))


### Bug Fixes

* 修复嵌套操作锁冲突 ([cc0a91c](https://github.com/bosens-China/AgentWeave/commit/cc0a91c7d631ac2002b13dbfb62bc1f50124f1b8))
