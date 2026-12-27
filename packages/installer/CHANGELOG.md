# Changelog

## [1.0.1](https://github.com/bosens-China/AgentWeave/compare/install-v1.0.0...install-v1.0.1) (2026-12-27)


### Bug Fixes

* **cli:** 修复 Codex 空缓存目录清理与同名插件 Release 归档发现 ([27fcc62](https://github.com/bosens-China/AgentWeave/commit/27fcc623fb29d3088c0c8e835d720464fe785835))

## [1.0.0](https://github.com/bosens-China/AgentWeave/compare/install-v0.7.1...install-v1.0.0) (2026-12-26)


### Tests

* **install:** 补齐 1.0 协议前向兼容测试并适配官方图标路径 ([4ab4227](https://github.com/bosens-China/AgentWeave/commit/4ab4227f04a1db86a392eafa2102501f8fe25949))

## [0.7.1](https://github.com/bosens-China/AgentWeave/compare/install-v0.7.0...install-v0.7.1) (2026-12-25)


### Bug Fixes

* **install:** 安装与卸载时安全清理陈旧分发账本条目 ([2270e12](https://github.com/bosens-China/AgentWeave/commit/2270e1239ebbd25f0e4ff1d9b6cc2035a96e41f6))

## [0.7.0](https://github.com/bosens-China/AgentWeave/compare/install-v0.6.1...install-v0.7.0) (2026-12-24)


### Features

* **install:** 优化 Release 自动拉取瞬态重试与回退诊断恢复 ([74012dc](https://github.com/bosens-China/AgentWeave/commit/74012dcff30f4a3859fed58ee689e563adf12560))
* 支持 Release 归档按内容去重打包与消费端透明展开 ([c3e9619](https://github.com/bosens-China/AgentWeave/commit/c3e961960600fb25f5ae10b66cae5912121a5596))

## [0.6.1](https://github.com/bosens-China/AgentWeave/compare/install-v0.6.0...install-v0.6.1) (2026-12-23)


### Bug Fixes

* **install:** 统一平台检测与全部安装的选择范围，修正检测进度计数 ([bbf5518](https://github.com/bosens-China/AgentWeave/commit/bbf5518bfffd981cf49e40139ae7b74129f659ed))
* 修复 Codex 子智能体转换并保护升级和卸载时的用户文件 ([77a31eb](https://github.com/bosens-China/AgentWeave/commit/77a31eb32be20f895316b9f7bf75f227f86db38b))

## [0.6.0](https://github.com/bosens-China/AgentWeave/compare/install-v0.5.2...install-v0.6.0) (2026-12-23)


### Features

* **install:** 支持受管单文件安装、插件 Skill 撞名提醒与零依赖终端步骤进度 ([92c2ca8](https://github.com/bosens-China/AgentWeave/commit/92c2ca8ce7a0477b1930f5c42c7cc4db304b4e56))

## [0.5.2](https://github.com/bosens-China/AgentWeave/compare/install-v0.5.1...install-v0.5.2) (2026-12-17)


### Bug Fixes

* **install:** 安装器暂存移出宿主监控目录并在改名受阻时回退原地写入 ([2d4985b](https://github.com/bosens-China/AgentWeave/commit/2d4985ba05535620374d0404fd912d4150f3108f))

## [0.5.1](https://github.com/bosens-China/AgentWeave/compare/install-v0.5.0...install-v0.5.1) (2026-12-17)


### Bug Fixes

* **install:** 只读检查过滤卸载提示并按记录追踪 Pi MCP 清理 ([a4cef92](https://github.com/bosens-China/AgentWeave/commit/a4cef92739535287bc6bb88235144e4b29a4fb8b))

## [0.5.0](https://github.com/bosens-China/AgentWeave/compare/install-v0.4.1...install-v0.5.0) (2026-12-15)


### Features

* **installer:** 支持原地增量升级回退、逐目标可读报错与 cleanup 子命令 ([361c00d](https://github.com/bosens-China/AgentWeave/commit/361c00d9080391a723a9d1c710e09f7fe6986047))


### Bug Fixes

* **pi:** 为独立安装器写入归属标记并在管理端接管后自动清理旧目录 ([42c070a](https://github.com/bosens-China/AgentWeave/commit/42c070a0e15faf3273534848235210c2e04ae5fa))

## [0.4.1](https://github.com/bosens-China/AgentWeave/compare/install-v0.4.0...install-v0.4.1) (2026-12-15)


### Bug Fixes

* **protocol,install,cli:** 修复 Windows 跨平台原生 CLI 执行与 Codex 插件安装兼容 ([113b2c5](https://github.com/bosens-China/AgentWeave/commit/113b2c55e37c993dfa26846fe634d8f4479a8eb6))

## [0.4.0](https://github.com/bosens-China/AgentWeave/compare/install-v0.3.0...install-v0.4.0) (2026-12-11)


### Features

* **plugin:** 补齐官方插件展示元信息、图标并排除发版元数据 ([1a9c6a6](https://github.com/bosens-China/AgentWeave/commit/1a9c6a697268eec204505e6589ede565ca81e00c))

## [0.3.0](https://github.com/bosens-China/AgentWeave/compare/install-v0.2.1...install-v0.3.0) (2026-12-11)


### Features

* **install:** 支持全局规则区块写入、升级自动清理与按平台卸载 ([7ab6c26](https://github.com/bosens-China/AgentWeave/commit/7ab6c269b1a4baed0f19e45d22d0c4d963ad2c0f))

## [0.2.1](https://github.com/bosens-China/AgentWeave/compare/install-v0.2.0...install-v0.2.1) (2026-12-10)


### Bug Fixes

* **install:** 兼容主目录外原生配置路径、修复多插件筛选去重并支持私有 Release 下载 ([3665318](https://github.com/bosens-China/AgentWeave/commit/366531843f16153a803148bfec63ff3a5bc05574))

## [0.2.0](https://github.com/bosens-China/AgentWeave/compare/install-v0.1.0...install-v0.2.0) (2026-12-10)


### Features

* **protocol,core,install:** 完善协议版本校验、原子构建与安装回滚 ([1ea4019](https://github.com/bosens-China/AgentWeave/commit/1ea4019c7786c8b9b68eb6fa6bd871885665b189))
* **protocol,core,install:** 支持三模式分发协议与 GitHub Releases 归档打包安装 ([af6d604](https://github.com/bosens-China/AgentWeave/commit/af6d6040880abfe90c359358793006c47a69798a))
* 扩展适配器与资源管理能力 ([666d21c](https://github.com/bosens-China/AgentWeave/commit/666d21cb5b407f8be440bfa1a14ac5ea6866c596))
