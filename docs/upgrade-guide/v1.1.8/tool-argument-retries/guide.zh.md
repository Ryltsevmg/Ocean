---
kind: upgrade-guide
description: "DeepSeek 和 pi-ai 现在单独报告已完成工具调用的无效参数，并默认重试。"
---

# 重试无效工具参数

[English](guide.md) | 中文

## 变更

DeepSeek 和 pi-ai 以前将已完成工具调用的无效 JSON 或非对象参数报告为 `MALFORMED_RESPONSE`。现在，适配器在分派该响应中的任何调用前报告 `INVALID_TOOL_ARGUMENTS`。默认普通策略的所有可重试错误共用五次重试额度。额外请求可能产生费用。截断的输出保留令牌上限原因。

## 迁移

1. 在提供方的 `cordis.yml` 配置中检查 `retryPolicy.retryableCodes`。如果显式重试 `MALFORMED_RESPONSE` 且希望继续重试无效参数，请添加 `INVALID_TOOL_ARGUMENTS`。要保留原普通策略默认值，请仅列出 `EMPTY_RESPONSE`、`RATE_LIMIT`、`SERVER`、`TIMEOUT` 和 `TRANSPORT`。
2. 更新错误处理程序，读取历史会话时识别这两个错误码。保留原有日志。
3. 重新打开提供方重试设置，确认**工具参数无效**与所选策略一致。模拟一次无效响应后成功，启用重试时应记录一次失败和一次重试，失败响应中的工具均不执行。
