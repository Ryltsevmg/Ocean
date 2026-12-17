---
description: "带每台设备独立的已处理与稍后提醒状态的跨会话注意收件箱。"
kind: "package-reference"
---

# @ocean/ocean-client-ui-inbox

[English](README.md) | 中文

## 概述

在一个侧栏面板中显示所有等待用户处理、仍在运行或已被搁置的保留根会话。每行可打开会话、稍后提醒一小时或标记为已处理；已处理与稍后提醒只保存在当前设备。面板读取共享的会话列表与 UI 状态，因此审批、提问、计划审查或未读完成无需第二个注意来源即可出现。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在侧栏选择 **收件箱**。**需要你** 列出有等待审批、提问、计划审查或未读完成的会话；**进行中** 列出运行中的会话；**已处理** 列出空闲会话和用户标记过的会话。计数与行一致。

每行可在主视图打开对应会话。**稍后提醒** 在当前设备隐藏该行一小时，**标记为已处理** 将其移入已处理区，**恢复** 将其移回。等待审批或回答的行没有 **标记为已处理** 操作；请先在会话中处理。延迟或处理不会改变会话数据，也不会向其日志追加内容。

<a id="understand-the-implementation"></a>
## 理解实现

插件注册一个键为 `inbox` 的 `main` 页面和一个 `sidebar.panellist` 图标。页面读取根级 `useSessions` 与 `useSessionStatus` 钩子，因此 Host 会话列表仍是唯一花名册。行是纯投影：跳过子代理与空白行，待处理与未读优先于运行状态，已稍后提醒的行在截止时间前不出现。

已处理与稍后提醒使用声明式入口 store 和浏览器本地存储键 `ocean.inbox.v1`。所有变更由 store 负责，页面不直接写存储；存储被拒绝时，当前窗口保留内存中的选择。

<a id="further-exploration"></a>
## 进一步探索

- [Session controller](../../api/session-controller/README.zh.md) — 页面读取的列表与状态事实。
- [Web client](../../web/README.zh.md) — slot 与 store 约定。
- [Sidebar](../ui-sidebar/README.zh.md) — 面板注册与图标座位。

<a id="model-experience"></a>
## 开发备注

无。

## 模型体验

无，因为此包只是本地 UI 状态，不接触提示词、消息、schema、流或工具结果。打开会话走普通对话路径，本地偏好对模型不可见。

#### KV 缓存影响

无模型请求前缀变化。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **每设备偏好。** 已处理与稍后提醒不会跨浏览器或跨设备同步；Host 持久化水位线延后。
- **不会自动处理。** 会话只在空闲或用户标记时进入 **已处理**；收件箱不会根据空闲时间推断完成。
- **没有分组或批量操作。** 行是平铺的，一次只打开、延迟或处理一个会话。
- **仅手动稍后提醒。** 唯一预设是一小时；自定义截止时间选择器延后。

<a id="dev-note"></a>
