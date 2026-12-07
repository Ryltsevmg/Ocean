---
kind: upgrade-guide
description: "Host 崩溃后重复提交提示词请求可能返回 session/prompt-outcome-unknown。"
---
# 处理中断的提示词请求

[English](guide.md) | 中文

## 变更

过去，Host 崩溃后，客户端使用已接收的 `session/prompt` 请求 ID 重试时，即使没有模型响应，也会收到确认。现在，如果 Host 无法确认结果，会返回 `session/prompt-outcome-unknown`。原始输入仍保存在 Session 中。

## 迁移

1. 重试 `session/prompt` 时保留原来的 `requestId`。Host 根据日志中的输入选择记录重试符合条件的消息。参见 [Session 日志字段](../../../persistence-changes/2026-12-02-step-input-message-ids.zh.md)。
2. 收到 `session/prompt-outcome-unknown` 时，停止自动重试并显示会话供用户核对。由用户决定是否发出新请求。
3. 确认收到此错误后，保存的输入仍然存在，客户端保持空闲。
