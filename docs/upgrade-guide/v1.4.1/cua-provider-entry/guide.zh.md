---
kind: upgrade-guide
description: "根入口 @ocean/ocean-cua 不再导出 installCua 和 CuaConfig schema 值；自定义平台 provider 改为从两个子路径导入。"
---

# `@ocean/ocean-cua` 把 provider 值移到子路径

[English](guide.md) | 中文

## 变更

`@ocean/ocean-cua` 的根入口现在只导出 `CuaAccess` 服务、共享类型和 Client 标记。`installCua` 和 `CuaBackend` 类型移到了 `@ocean/ocean-cua/provider`；`CuaConfig` schema 值和类型移到了已有的 `@ocean/ocean-cua/config`，与 `CuaConfigFields` 并列。插件包入口只导出 Loader 加载的内容，因此这些值离开了入口。三个随附的 provider（`cua-linux`、`cua-macos`、`cua-windows`）已经使用新路径。只有从根入口导入 `installCua` 或 `CuaConfig` 值的自定义 Computer Use provider 受影响；升级后该导入无法解析。

## 迁移

1. 在 provider 入口中，从 `@ocean/ocean-cua/provider` 导入 `installCua` 和 `CuaBackend`，从 `@ocean/ocean-cua/config` 导入 `CuaConfig`（值或类型）和 `CuaConfigFields`。移除根入口导入中的 `installCua` 和 `CuaConfig`。
2. 照旧在 provider 的 `dependencies` 或 `peerDependencies` 中声明 `@ocean/ocean-cua`；子路径随同一个包发布。
3. 挂载该 provider 并启动 Host，确认 Computer Use 工具已注册；仍从根入口导入的 provider 会在加载时因导出无法解析而失败。
