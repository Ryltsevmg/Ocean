---
kind: upgrade-guide
description: "即使处于完全访问模式，Agent 发起的插件 profile 变更现在也需要批准。"
---

# 完全访问模式下的插件 profile 变更需要批准

[English](guide.md) | 中文

## 变更

此前，`plugin_manager` 工具在 `danger-full-access` 模式下可以直接修改 profile，无需逐次批准。现在，每次变更都需要批准，包括安装、启用、移除组合包以及设置兼容性豁免。读取清单、操作人员直接运行的命令和「插件」页面不变。

## 迁移

1. 在交互式会话中保持审批提示开启。检查具体操作和目标后，再批准每次插件 profile 变更。
2. 如果非交互式 profile 使用审批策略 `never`，或没有审批渠道，请由操作人员在自动化运行前完成插件配置。使用 `ocean plugin --profile <profile> --help` 查看具体命令，或在「插件」页面配置 profile。
3. 恢复自动化前，确认选中及安装的组合包符合预期的 profile 配置。
