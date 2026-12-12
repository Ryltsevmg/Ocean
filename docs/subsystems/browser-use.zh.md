# 浏览器操作

[English](browser-use.md) | 中文

浏览器操作让模型通过配置的提供方检查与操作网页。OCEAN 拥有任务循环；提供方提供浏览器操作，并在一个实时 Session 的多个轮次之间保留浏览器状态。

## 提供方注册

在同一组合中挂载 [`ocean-browser-use`](../../packages/browser-use/browser-use/README.zh.md) 和一个提供方。共享服务只注册名称，并拒绝任何第二个提供方，包括同名实例。它不包含通用浏览器操作方法、浏览器资源或模型控制的选择器，自身也不添加模型可见内容。

配置选择提供方；模型无法在运行时切换提供方。提供方拥有自己的工具、结果渲染、图像支持、配置与浏览器资源，并为其持有的浏览器执行 Session 隔离。提供方工具使用常规 OCEAN 执行管线与 Session 日志。

<a id="desktop-in-app-provider"></a>

## Desktop 应用内提供方

本地 Desktop Host 在 profile 启动后安装 `browser_*` 工具。用户可以将最多八个右侧 Sidebar 浏览器 tab 共享给一个 Session 的 agent（智能体），并分别撤销共享。Electron 主进程管理 guest，校验针对活动共享 tab 的命令。工具返回长度受限的文本观察或截图附件。browser-use 服务空闲时，Desktop 提供方注册自身。其他提供方占用服务时，Desktop 的工具仍然可用。见 [Desktop 提供方](../../packages/browser-use/tool-browser-desktop/README.zh.md)。

<a id="desktop-roadmap"></a>

## Desktop 路线图

第一阶段已实现：每个 Session 一个显式共享的 Sidebar tab、带元素 ref 的语义 snapshot、click 与普通文本 fill、navigate/back/forward/reload、敏感字段拒绝以及有界观察。阶段 2.1 已实现：`browser_screenshot` 捕获一张有界视口 PNG，按插件配置缩放并限制字节，经 attachment 服务存储并以持久 image 引用返回。阶段 2.2 已实现：有界的 press_key/scroll/select/check 原语、仅 Page domain 的 JavaScript 对话框观察与应答，以及变更操作可选的 `confirmActions` 审批屏障。阶段 2.3 已实现：每个 Session 最多八个共享 tab，browser_tabs/browser_tab_select 在活动 tab 上操作；关闭与取消共享仍仅限用户。阶段 3.1 已实现：共享 tab 的下载被捕获到应用 userData 目录并由 `browser_downloads` 列出（私有 tab 仍禁止下载），`browser_upload` 只为 `uploadAllowedRoots` 下的路径应答文件选择器（默认为空）。阶段 3.2 已实现：`browser_console` 与 `browser_network` 读取通过共享 guest 唯一 debugger 的 Page、Runtime、Network CDP domain 收集的有界近期 console 行与请求记录。阶段 3.3 已实现：`browser_handoff` 将活动 tab 连同消息交还用户，在按下恢复前拒绝其他操作，并在完成后以页面树返回。共享的原生标签页支持[元素批注和可选截图](../../packages/client/ui-sidebar-browser/README.zh.md#desktop-agent-sharing)。第三阶段加入白名单下载/上传、受限 console/network 检查，以及与 Codex 应用内浏览器对齐的标注/handoff。每个阶段都保留逐 tab 显式开启与 Host/main 分离；任何阶段都不向模型暴露任意 JavaScript。

[Sidebar 浏览器](../../packages/client/ui-sidebar-browser/README.zh.md#browser-menu)介绍了历史记录、Cookie 和已保存的登录信息。

浏览器后续计划包括以下控件。

- **浏览器设置。** 添加独立设置页，提供启用开关、普通链接和 localhost 链接各自的打开位置，以及显示完整 URL 的选项。
- **导入与自动填充。** 由用户选择来源浏览器和导入的数据类型（包括 Cookie），确认后开始导入。添加跨站点编辑登录信息的管理器、联系人自动填充和扩展管理器。
- **交接。** 允许用户设置网站出现验证码时浏览器如何请求同意或交还控制权。
- **下载。** 支持用户发起的下载、默认下载目录、每次下载时询问保存位置和下载历史。
- **站点与 agent 权限。** 添加摄像头和麦克风权限、用户授予的 agent 浏览历史访问权限、WebMCP 权限，以及各站点独立的导航和下载规则。
- **开发者访问。** 评估用于开启完整 Chrome DevTools Protocol（CDP）访问权限的开发者选项，并确定撤销权限的方式。
- **浏览器菜单。** 添加页内查找、打印、缩放、设备模拟和用户截图命令。

## 生命周期

提供方在停止接收工具调用、关闭资源并等待自有工作期间保留注册；`ctx.browserUse.providerName` 在释放前一直报告该名称。启动失败的插件会释放其尝试的注册。取消无法撤销已交付的浏览器操作，独立 OCEAN 进程也不受某一提供方保留的约束。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxbrowseruse--browseruseregistry"></a>

### `ctx.browserUse` — `BrowserUseRegistry`

Owns one optional provider registration in the shared browser-use service.

```ts cordis-catalog
/**
 * Reserve the sole provider slot until the contribution is disposed.
 * A second registration fails even when it repeats the current name. Providers
 * must stop their tools and await owned work before releasing this registration.
 * @param name - provider-owned name used in registration diagnostics.
 * @returns the effect disposer for this exact registration.
 */
register(name: BrowserUseProviderName): () => Promise<void>
```

Source: [`packages/browser-use/browser-use/src/index.ts`](../../packages/browser-use/browser-use/src/index.ts)
<!-- END GENERATED cordis-surface -->
