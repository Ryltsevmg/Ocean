---
kind: upgrade-guide
description: "Anthropic 模型连接不再提供新的 Claude.ai OAuth 登录。"
---

# 新的 Anthropic 连接使用 API 密钥

[English](guide.md) | 中文

## 变更

`anthropic` 提供方之前支持浏览器登录和 API 密钥。Ocean 的新连接现使用 API 密钥，已授权的账号仍可退出。独立的 Claude Code 子代理没有变化。

## 迁移

1. 打开**设置 → 模型**并编辑 `anthropic`。如果旧账号已登录，请先退出。
2. 选择主账号或添加 API 密钥账号。输入 Anthropic Console API 密钥并应用更改。Host 管理员也可以为主账号配置 `ANTHROPIC_API_KEY`。
3. 重新打开提供方并检查连接。成功获取模型列表即表示凭据可读取目录。
