---
description: "`/side` 命令：分叉当前 Session，并把一个问题作为侧边聊天发给子会话。"
kind: "package-reference"
---

# @ocean/ocean-command-side

[English](README.md) | 中文

## 概述

`ocean-command-side` 为交互式 Session 增加 `/side <question>`。命令分叉当前 Session，把问题作为子会话的第一条用户消息发送，并返回子会话 id。子会话是普通分叉会话：保留父会话已完成的历史，独立运行，并出现在会话列表中。命令不会打开右侧标签页、修改父会话草稿，也不会在父会话中启动模型轮次。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [开发备注](#dev-note)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

把命令与命令注册表、交互式 Host 的 `sessionController` 一起挂载：

```yaml
- id: command-side
  name: '@ocean/ocean-command-side'
```

输入 `/side` 和问题。命令会去掉首尾空白，在最近一个已完成轮次处分叉，并把文本排入子会话。空输入返回 `Usage: /side <question>`。没有可用的 `sessionController` 时返回 `Side chats require an interactive Host.`；分叉或发送失败会报告错误，不会自动重试。

<a id="understand-the-implementation"></a>
## 理解实现

`startSideChat` 以 `allowMigration: false` 和 `origin: 'side-chat'` 调用 `sessionController.fork`，检查命令取消信号，然后通过 `sessionController.prompt` 排入一个文本片段。子会话 header 记录 `origin: 'side-chat'` 并在 `parentSession` 中记录来源；命令只返回子会话 id；因为不改变父会话内容，除命令生命周期记录外不写父会话事件。命令使用 `recordInput: false`，避免问题在父会话日志中重复。

<a id="further-exploration"></a>
## 进一步探索

- [Subagent 子系统](../../../docs/subsystems/subagent.zh.md) — 分叉与子会话语义。
- [Web Side Chat](../../client/ui-subagent/README.zh.md) — 打开分叉并引用选中文本的标签页。

<a id="dev-note"></a>
## 开发备注

测试覆盖 fork/prompt 顺序以及 prompt 前的取消。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 命令不会打开 Side Chat 标签页；子会话在会话列表和来源对话的 **侧边聊天** 头部操作中可见。Web 选区操作 **在侧边聊天中提问** 覆盖标签页流程。
- 分叉使用最近一个已完成轮次；`/side` 不接受显式边界。
