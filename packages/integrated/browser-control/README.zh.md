---
description: "通过本地中继将 Chrome 配置文件连接到 Ocean。"
kind: "package-reference"
---

# @ocean/ocean-browser-control

[English](README.md) | 中文

## 概述

通过已有的 Chrome 配置文件让 Ocean 浏览获准的 HTTPS 网站。配对和网站访问权限由你控制。桌面端内嵌侧栏独立运行。

## 目录

- [使用此包](#use-this-package)
- [实现原理](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

在 macOS 或 Linux 上打开**设置 → 浏览器 → 外部浏览器控制**。从 Chrome 网上应用店安装 Ocean 扩展，然后选择**连接**。打开设置只读取当前配置，不会配对浏览器、授予网站权限或启动中继。

**禁用浏览器工具**会在停止浏览器操作前请求确认。桌面端侧栏使用独立的内嵌浏览器，仍可使用。Web 应用提供两个 Host 插件和设置面板，无需另外安装 Ocean 包。

<a id="understand-the-implementation"></a>
## 实现原理

<details>
<summary>连接与生命周期</summary>

Host 检查本地中继注册信息，仅在中继确认配对后保存所选地址和浏览器 ID。有多个中继时请选择一个。授权保留在 Chrome 配置文件中，私有令牌文件保留在 Host。

</details>

<a id="model-experience"></a>
## 模型体验

### 外部浏览器工具

#### 模型看到的内容

启用后，[提供程序](src/runtime.js)提供浏览器操作指引和 `ocean_browser_` 工具，用于导航、读取快照、点击、输入文本和移交用户。结果可包含页面文字。

#### 令牌影响

指引和工具定义增加输入令牌。快照大小决定进入对话的页面文字量。

#### KV 缓存影响

切换可用工具可能改变缓存前缀。页面结果追加到对话中。

## 已知限制与待办工作
<a id="known-limitations-and-deferred-work"></a>

- **共享登录状态：** 各会话共享 Chrome 配置文件的登录状态。密码、验证码和支付信息由用户接手输入。
- **结果不确定：** 超时的操作可能已经完成。在新会话重试前先检查浏览器。

MIT。参见 [LICENSE](LICENSE)。

<a id="dev-note"></a>
### 开发备注

无。
