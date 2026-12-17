---
kind: upgrade-guide
description: "侧边聊天在 Session header 中记录新的 origin，旧 Host 会拒绝读取。"
---

# 侧边聊天记录 `origin: 'side-chat'`

[English](guide.md) | 中文

## 变更

侧边聊天——由选中文本上的 **在侧边聊天中提问** 或 `/side` 创建的分叉——现在在 Session header 中记录 `origin: 'side-chat'`，并在 `parentSession` 中记录来源。普通分叉和 subagent 子会话不变。来源会话的头部列出它的侧边聊天；归档来源会像对待 subagent 子会话一样停止并封锁它们。旧 Host 会拒绝打开侧边聊天 Session，因为其 header 校验只接受 `subagent` origin；[持久化记录](../../../persistence-changes/2026-12-17-side-chat-origin.zh.md)说明了两个方向的读取行为。

## 迁移

1. 升级所有共享 Session 存储的 Host；旧 Host 无法打开升级后创建的侧边聊天，这些会话也不会被改写。
2. 在对话中选中文本，确认 **在侧边聊天中提问** 会打开侧边聊天；再确认头部显示 **侧边聊天 · 1**，并能从中打开该侧边聊天。会话列表仍把侧边聊天显示为独立对话。
3. 要回到旧版本，请停止 Host。侧边聊天 Session 保持已存储状态，下次升级后重新可读；不要删除它们。
