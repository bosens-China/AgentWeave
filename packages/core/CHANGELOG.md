# Changelog

## [1.0.1](https://github.com/bosens-China/AgentWeave/compare/core-v1.0.0...core-v1.0.1) (2026-12-28)


### Bug Fixes

* **core:** 构建期校验 SKILL.md 的 YAML 元数据与 description 1024 字符上限 ([1456d3c](https://github.com/bosens-China/AgentWeave/commit/1456d3cd57348fd67727ee4c0c6cf2ec4601ac51))

## [1.0.0](https://github.com/bosens-China/AgentWeave/compare/core-v0.7.1...core-v1.0.0) (2026-12-26)


### Features

* **core:** 冻结 1.0 外部标准协议基线并加固打包版本与锁文件前向兼容 ([78d5636](https://github.com/bosens-China/AgentWeave/commit/78d5636fa712524bb6698b18513421313c9ef48b))

## [0.7.1](https://github.com/bosens-China/AgentWeave/compare/core-v0.7.0...core-v0.7.1) (2026-12-25)


### Bug Fixes

* **core:** 将 Codex 插件与 MCP 输出 $schema 改回 1.0.0 以匹配官方客户端白名单 ([4b2af00](https://github.com/bosens-China/AgentWeave/commit/4b2af0078662e7259aa8d3c287f506ade3e61558))
* **core:** 省略非 Codex stdio envVars 透传、修正多平台插件提取与 Cursor/Pi 打包 ([c6c0601](https://github.com/bosens-China/AgentWeave/commit/c6c0601ee93751dd435cefcc1a929075a104ac5a))

## [0.7.0](https://github.com/bosens-China/AgentWeave/compare/core-v0.6.1...core-v0.7.0) (2026-12-24)


### Features

* 支持 Release 归档按内容去重打包与消费端透明展开 ([c3e9619](https://github.com/bosens-China/AgentWeave/commit/c3e961960600fb25f5ae10b66cae5912121a5596))

## [0.6.1](https://github.com/bosens-China/AgentWeave/compare/core-v0.6.0...core-v0.6.1) (2026-12-23)


### Bug Fixes

* **core:** 校验 Pi MCP 名称并省略 stdio 同名环境变量透传 ([0b28034](https://github.com/bosens-China/AgentWeave/commit/0b280343ca7124fa306de6aa2de8c270eb5f40fb))

## [0.6.0](https://github.com/bosens-China/AgentWeave/compare/core-v0.5.1...core-v0.6.0) (2026-12-23)


### Features

* **core:** 支持 Codex 1.1.0 协议与 TOML 子智能体编译、Claude 插件数据目录映射与 Hooks 别名逆还原 ([0bcb46a](https://github.com/bosens-China/AgentWeave/commit/0bcb46a37687b5837465fb2e9eb17e3143767137))

## [0.5.1](https://github.com/bosens-China/AgentWeave/compare/core-v0.5.0...core-v0.5.1) (2026-12-17)


### Bug Fixes

* **core:** 开启规则自动回退时不再输出构建期将来时警告 ([239342a](https://github.com/bosens-China/AgentWeave/commit/239342a1bc0ceba2c7109ad770a48fcea3cb8cd9))

## [0.5.0](https://github.com/bosens-China/AgentWeave/compare/core-v0.4.0...core-v0.5.0) (2026-12-16)


### Features

* **core:** 支持多仓库标准插件与纯 Skills 仓构建期聚合、锁文件与 Release 快照 ([34a48ae](https://github.com/bosens-China/AgentWeave/commit/34a48ae8fb32fa740f0d7afeac1495cfc9350ce5))

## [0.4.0](https://github.com/bosens-China/AgentWeave/compare/core-v0.3.0...core-v0.4.0) (2026-12-15)


### Features

* **core,adapters:** 支持跨平台规则、子智能体、Hooks 工具别名和插件数据目录提示 ([b03ec54](https://github.com/bosens-China/AgentWeave/commit/b03ec54acc9a015a3e66af4890e3986d9e449756))

## [0.3.0](https://github.com/bosens-China/AgentWeave/compare/core-v0.2.1...core-v0.3.0) (2026-12-11)


### Features

* **core:** 收紧插件约定目录并支持 Cursor 注释指令与全局规则区块降级 ([84803ee](https://github.com/bosens-China/AgentWeave/commit/84803eed2fafc460f400e1209b0b353dd6da6c64))

## [0.2.1](https://github.com/bosens-China/AgentWeave/compare/core-v0.2.0...core-v0.2.1) (2026-12-10)


### Bug Fixes

* **core:** 统一 tar 归档码点排序并拒绝路径中的换行符 ([9e2707b](https://github.com/bosens-China/AgentWeave/commit/9e2707b0f943512702fbdd03c5a3048e582a02f6))

## [0.2.0](https://github.com/bosens-China/AgentWeave/compare/core-v0.1.0...core-v0.2.0) (2026-12-10)


### Features

* **protocol,core,install:** 完善协议版本校验、原子构建与安装回滚 ([1ea4019](https://github.com/bosens-China/AgentWeave/commit/1ea4019c7786c8b9b68eb6fa6bd871885665b189))
* **protocol,core,install:** 支持三模式分发协议与 GitHub Releases 归档打包安装 ([af6d604](https://github.com/bosens-China/AgentWeave/commit/af6d6040880abfe90c359358793006c47a69798a))
* 扩展适配器与资源管理能力 ([666d21c](https://github.com/bosens-China/AgentWeave/commit/666d21cb5b407f8be440bfa1a14ac5ea6866c596))
