---
kind: upgrade-guide
description: "Ocean 标准配置不再将会话日志附加到 DeepSeek API 请求中。"
---

# DeepSeek 会话日志上传

[English](guide.md) | 中文

## 变更

标准配置停用会话日志上传插件，并移除通用设置中的开关。之前保存的上传偏好无法启用已停用的插件。适配器仍会发送推理所需的对话上下文。

## 迁移

标准配置无需操作。仍可查看本地历史记录和手动导出日志。若使用自定义覆盖配置，请检查是否显式重新启用了 `session-log-deepseek` 条目。移除该覆盖项即可使用标准行为。
