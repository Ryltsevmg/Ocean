---
kind: upgrade-guide
description: "DeepSeek 会话日志上传现在需要显式启用。"
---

# DeepSeek 会话日志上传默认关闭

[English](guide.md) | 中文

## 变更

在 1.1.3 中，省略 `enabled` 设置时，`session-log-deepseek` 默认上传会话日志。现在该设置默认为 `false`。显式设置 `enabled: true` 或 `enabled: false` 的 profile 保持原有配置行为。启用后，日志包含规范事件数据（包括工具结果和秘密），不做脱敏，并发送到内置 DeepSeek 适配器配置的 API 地址；该地址可以是第三方或 HTTP。

## 迁移

1. 如需继续上传，请启用 **设置 → 通用 → 随 DeepSeek API 请求发送会话日志**；对于非 Desktop profile，也可将以下条目添加到 `$OCEAN_HOME/profiles/<profile>/cordis.patch.yml`：

   ```yaml
   - id: session-log-deepseek
     config:
       enabled: true
   ```

   patch 会替换条目的整个配置；请保留 `maxBytes` 等其他已配置字段。home patch 和命令行 overlay 具有更高优先级。
2. 确认开关已开启。对于非 Desktop profile，也可使用 `ocean --profile <profile> --dump-config` 检查 `session-log-deepseek` 条目，确认生效的 patch 将 `enabled` 设为 `true`；Desktop 请使用界面检查。
3. 如需保持上传关闭，在没有任何层设置 `enabled` 或生效值已显式设为 `false` 时无需更改。生效的 `enabled: true` 会保持启用：请关闭开关，或在生效的配置层将其改为 `enabled: false` 并保留其他字段。优先级更高的 home patch 或命令行 overlay 可能覆盖 profile 设置并阻止冲突的界面写入；此时请修改该层。
