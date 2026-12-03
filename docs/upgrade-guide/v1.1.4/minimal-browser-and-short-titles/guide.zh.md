---
kind: upgrade-guide
description: "Desktop minimal 的浏览器工具准入以及简短首条消息的本地标题。"
---

# minimal 中的浏览器共享与简短会话标题

[English](guide.md) | 中文

## 变更

在 Desktop 的 `minimal` 预设中，用户向当前 Session 共享标签页后，浏览器工具才会出现在下一次模型请求中。若规范化的首条消息符合本地回退限制（五个词及 40 个 UTF-8 字节），基础 bundle 会将其保留为标题。

## 迁移

1. 在要求 minimal agent 使用浏览器前，打开浏览器面板并在标签页上启用**与 Agent 共享**。需要以前工具声明的自定义工作流可在 Desktop profile 的 `browser-use-desktop` 配置行上设置 `shareFirstPresets: []`，并保留该行的其他设置。
2. 在会话中使用 `/regenerate-title` 可根据首条消息生成标题。如需为简短的首条消息自动生成标题，在 profile 的 `session-title` 配置行上设置 `keepCompleteFallback: false`，并保留其[三项必填限制](../../../../packages/session/session-title/README.zh.md#use-this-package)。
