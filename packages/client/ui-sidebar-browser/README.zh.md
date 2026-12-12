---
description: "右侧 Sidebar 浏览器 tab：在 sandbox 中访问 HTTP(S) 页面，包括 loopback 服务。"
kind: "package-reference"
---

# @ocean/ocean-client-ui-sidebar-browser

[English](README.md) | 中文

## 概述

在独立的右侧 Sidebar tab 中浏览 HTTP(S) 页面，包括 loopback 服务。Web 与远程 Desktop Host 视图使用 iframe。本地 Desktop Host 使用 Electron `<webview>`，支持原生导航历史并保留打开的页面。被访问内容无法访问 Electron 或 Node。

桌面版的设置 → 浏览器通过 `settings.browser.control` 在内置浏览器配置上方显示外部连接。外部 Chrome 扩展使用其自身的浏览器配置。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Browser 在 Web profile 中默认禁用，在 Desktop 中默认启用。Web 用户可通过 profile patch 启用随附条目。可以从右侧 Sidebar guide 打开 **浏览器**并输入 HTTP(S) URL。Chat 的[链接偏好](../ui-chat/README.zh.md)选择**应用内侧边栏**时，HTTP(S) 链接会在此打开。不带 scheme 的主机名会补全为 HTTPS。公共目标与 loopback 目标使用相同的默认 sandbox。每次 guide 操作或委托到此的消息链接操作都会创建一个新的 Browser tab。

### 何时选择

当 Web 页面需要保留在当前 Session 旁时，选择 Browser。本地文件使用 [Document Preview](../ui-sidebar-documentpreview/README.zh.md)；站点拒绝 iframe 嵌入或需要本包不授予的浏览器 capability 时，使用明确的外部浏览器操作。

### 最小配置

本包没有插件配置字段。Web profile 通过其 profile patch 启用随附条目：

```yaml
- id: ui-sidebar-browser
  disabled: false
```

Client 插件可以调用 `ctx.sidebarRight.openTab('browser', { params: { url } })` 打开 tab。可选 URL 会在导航前接受与地址栏输入相同的校验。

命令 `browser.new` 在焦点停靠分栏打开独立浏览器页，替换开始页并保留已有内容页。从聊天区或浮动内容页触发时，使用活动停靠分栏。桌面默认键在 macOS 上为 Cmd+T，在 Windows 上为 Ctrl+T；Windows 和 macOS Web 使用[快捷键服务的平台默认值](../shortcuts/README.zh.md)；Linux Web 默认不绑定此命令。开始页按钮使用蓝色地球图标，并在按钮内显示有效快捷键，不额外弹出重复提示。


`/ports` 命令列出 Desktop 转发到本机回环地址的 Host 端口，并把所选端口以 `http://localhost:<port>` 打开在 Browser tab 中。该列表来自 Desktop 载体（[`ocean-desktop`](../../../apps/desktop/README.zh.md) 转发 `OCEAN_DESKTOP_FORWARD_PORTS` 指定的端口）；在 Web 和本地 Host 下没有任何转发，命令不可用。

工具栏提供后退、前进、刷新、前往和在系统浏览器中打开。iframe tab 提供临时 sandbox 开关，关闭后显示琥珀色警告。原生 Desktop tab 显示实际页面标题。重启后，tab 展示保存的标题和 URL，点击恢复或刷新即可打开该地址。

<a id="browser-menu"></a>
### 浏览器菜单

**手机预览**将页面宽度限制为 390 CSS 像素或可用宽度中的较小值。**恢复完整宽度**取消限制，无需重新加载。设备标识和触控行为保持不变。

**历史记录**按从新到旧排列共享配置或命名配置中最近访问的 100 个不同地址。可以搜索列表、选择条目重新打开地址或清空历史记录。访问页面或清空列表后，使用同一历史记录的其他窗口会同步更新。已打开的标签页仍可使用后退和前进导航。条目保留 origin 和路径，省略查询字符串和片段。原生 tab 记录观察到的导航；iframe tab 可以记录经工具栏或 OCEAN 打开的地址。

在私有原生 tab 中访问 HTTPS 站点时，可使用**密码和自动填充**。在只有一个可见当前密码字段的表单中输入登录信息，提交前选择**保存页面上的登录信息**。再次保存同一账号会更新登录信息。选择相同 origin 的已存账号可填充表单，然后由用户提交。用户也可删除账号。Desktop 使用操作系统的受保护存储在本地加密保存登录信息。受保护存储不可用时，Desktop 无法保存或读取登录信息。

**设置 → 浏览器**默认让同一 Host 上的所有项目共用配置。创建命名配置可使用其他账户。选择**按项目隔离**可使用原有工作区存储和未分组 Session 的独立存储。Web 和按项目隔离模式按 Session 保存历史记录。重新加载各个窗口即可切换。账户不会在配置之间迁移。持久 Cookie 在到期前跨重启保留。**清除网站数据**会清除当前配置的 Cookie 和站点存储，保留密码和历史记录。

设置中会列出有 Cookie 的网站。移除网站可能导致相关域名也退出登录。禁止代理访问会撤销该配置的现有授权。重新允许共享后需要逐个授权标签页。

在支持的 Mac 上，桌面版要求使用 Touch ID 管理密码和填充表单。选择 Chrome 密码 CSV 文件可以添加新的 HTTPS 账户。导入后请删除明文导出文件。最近 100 条密码操作记录包括保存、填充和删除。只有网站可以确认登录成功。

<a id="desktop-agent-sharing"></a>
### Desktop 的 Agent 共享

在已共享的本地桌面标签页中，选择**添加批注**，选中元素并输入评论，然后选择**添加到草稿**。点击只作用于选择器。草稿包含站点来源、路径、结构化 CSS 选择器和评论。页面变化可能使选择器失效。**附上屏幕截图**默认关闭，开启时会附上整个可见页面，包括可见的账户信息。请在发送前检查草稿。按 Escape 取消选择。

本地原生 tab 默认私有。**与 Agent 共享**授予当前 Session 的 agent（智能体）访问该页面的权限，包括页面中已登录的站点账号。每个 Session 最多可共享八个 tab。取消共享会取消待处理的交接，丢弃排队中的命令和观察结果。已经开始的操作完成后，私有控件可用。关闭 tab 同样会撤销访问。agent 可以通过 [Desktop 浏览器工具](../../../docs/subsystems/browser-use.zh.md#desktop-in-app-provider)操作共享页面。管理密码需要使用私有 tab。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

### 协议策略

地址解析器接受 HTTP 与 HTTPS，包括 loopback 目标。`file:` URL、脚本/data/blob 输入、内嵌凭据、OCEAN 应用自身 origin 和畸形地址会被拒绝。本地文件由 Document Preview 负责渲染。

### Iframe 载体

Web 默认使用 `sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox"`。frame 没有直接的下载或顶层导航 flag。popup 会脱离 sandbox；在 Web 中，逃逸的 popup 会保留 opener，并可以导航顶层应用。被访问的 origin 可以使用自身 Cookie 与 Web storage，但跨域目标无法读取 OCEAN DOM、storage 或 API 响应。iframe 不发送 referrer，也不添加包自有的 Permissions Policy，因此浏览器默认策略与用户授权生效。toolbar 可以为当前 tab occurrence 移除 sandbox；该选择不持久化。未受 sandbox 约束的页面可以按浏览器 activation 规则导航顶层应用，并使用下载、模态对话框和输入锁定。本包不代理或探测远程页面。

Web 记录 toolbar 提交和 typed tab 打开。导航状态机把每个受控 revision 的第一次 iframe load 视为已知，把后续 load 视为页面已经变化到不可读取 URL 的证据。进入 unknown 状态后，地址会显示标记，后退、前进和外部打开会禁用，刷新则返回最后一个受控 URL。body 重挂载时会重新加载应用最后已知的 URL，并且仅在尚无受控目标时使用可选初始 URL。不产生 iframe load 的 History API 与 fragment 变化仍不可见。iframe `error` event 会显示临时加载失败 notice，直到下一个受控加载，但不会改变 URL history。

### Controller

每个 tab 的 `BrowserController` 负责地址校验、命令和显式恢复。`BrowserFrame` 提供与载体无关的导航状态；`IframeImpl` 使用 `BrowserNavigation`，`ElectronWebViewImpl` 观察 Chromium history。`BrowserPresentation` 负责 DOM 的物理挂载。Slot injection 提供 `useBrowserState` 和普通 callback，React body 不接收 provider 对象或 observable。

`src/client/index.ts` 注册 Browser 功能。导航、视图和 Electron 适配器同属 `src/client/browser/`；`view/` 和 `electron/` 是该功能的内部组成部分，page factory 负责将导航提供者与对应的呈现对象组合起来。

Desktop 主进程批准 guest 租约，并执行挂载、导航和权限策略。preload 只暴露限定范围的 Browser 操作。共享声明通过标准 `/types` 出口配合 `import type` 引入；Host 与 Client 使用独立 tsconfig 编译。Desktop Browser tab 声明 `keepMounted`，Sidebar 因而在切 tab、切 Session、收起与浮动期间保留其 DOM。

页面刷新快捷键调用工具栏使用的同一重载操作。其 Tooltip 和 ARIA 组合随有效绑定更新。Desktop 通过所属窗口路由已批准 guest 中的有效快捷键；获焦 webview 必须仍持有该 guest 的租约。Web 保留浏览器专用组合。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [右侧 Sidebar](../../../docs/subsystems/sidebar-right.zh.md)——tab composition、导航与生命周期。
- [Document Preview](../ui-sidebar-documentpreview/README.zh.md)——本地源码、Markdown、图片、HTML 与 PDF 渲染。

-----

<a id="model-experience"></a>
## 模型体验

无。本包不注册工具、prompt section 或 Session event；Desktop Host 的可选 `browser_*` 工具见 [Desktop 的 Agent 共享](#desktop-agent-sharing)。

#### KV Cache 影响

本包无影响；Desktop Host 的 browser 工具结果属于普通 Session 内容，写入后会进入下一次模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

隔离策略有意放弃部分浏览器兼容性：

- 很多站点拒绝 iframe 嵌入，或需要默认 sandbox 不向 frame 授予的下载与顶层导航。HTTPS 应用还可能按 mixed-content 策略阻止公共 HTTP 页面。关闭 sandbox 会用自身限制换取兼容性，但不会绕过 mixed-content 或 private-network 策略。未受 sandbox 约束的 frame 可以按浏览器 activation 规则导航顶层应用，并使用下载、模态对话框和输入锁定。该模式不会按 Browser tab 隔离被访问 origin 的 Cookie，也无法阻止 iframe 内页面自行选择后续 URL。
- 在 Web 中，逃逸出 sandbox 的 popup 会保留 opener，并可以通过该链导航顶层应用。Desktop 会单独处理 popup 创建。
- 后续 iframe load 能表明发生了导航，但无法给出新的跨域 URL。History API 与 fragment 变化可能仍不可见；状态变成 unknown 后，Web 的后退与前进不可用。
- 出于安全原因，浏览器会隐藏很多 iframe 失败：DNS、TLS、mixed-content、CSP 与 `X-Frame-Options` 失败可能触发 `load`，也可能不提供可操作 event，而不是触发 `error`。加载失败 notice 只能作为 best-effort 提示。
- 只要 tab 仍在 Sidebar 布局中，保存的标题和 URL 就会跨刷新与插件卸载保留。关闭 tab 会删除其检查点。重启恢复不恢复页面内存、未保存的表单或 Chromium history 栈。
- 本地文件会被拒绝，并继续由 Document Preview 负责。
- 原生 guest 会拒绝权限请求和原生弹窗。通过检查的 HTTP(S) 弹窗请求会打开 Sidebar tab。Host 地址过滤覆盖 OCEAN Host 地址及其 loopback 别名，其他私有网络仍可能可达。
- 与 agent 共享需要本地原生 tab。共享失败后需由用户重试。
- 私有 tab 禁止下载。[Desktop 路线图](../../../docs/subsystems/browser-use.zh.md#desktop-roadmap)介绍用户下载、权限设置及其他计划中的浏览器控件。
- 页面可以修改或伪造 `data-ocean-agent-ref`；ref 只是 best-effort 标识，不是授权。Agent 必须在导航后重新读取，重大操作仍依赖用户在场，而不是强制确认步骤。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
