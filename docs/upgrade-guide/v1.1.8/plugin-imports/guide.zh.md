---
kind: upgrade-guide
description: "插件作者需要从包的子路径导入七个辅助值。"
---

# 更新插件导入路径

[English](guide.md) | 中文

## 变更

包根入口不再导出以下七个值。导入或重新导出它们的插件需要更新。无需修改 Cordis 配置或已保存的会话。

| 原导入路径 | 新导入路径 | 值 |
| --- | --- | --- |
| `@ocean/ocean-tools` | `@ocean/ocean-tools/pipeline` | `defineEffectTool`, `protectedEffect` |
| `@ocean/ocean-mcp-client` | `@ocean/ocean-mcp-client/review` | `connectionContractReviewerIn`, `createMcpToolContractScope` |
| `@ocean/ocean-agent-team` | `@ocean/ocean-agent-team/types` | `TeamOperationId` |
| `@ocean/ocean-workspace` | `@ocean/ocean-workspace/presets` | `workspacePresetDomainSpec`, `workspacePresetRecord` |

## 迁移

1. 拆分 TypeScript 或 JavaScript 文件中的混合导入。只将表中列出的名称移至新路径，插件本身仍从包根入口导入。
2. 更新重新导出的路径，使用版本一致的 Ocean 包重新构建插件。使用上表的公开路径，确保插件和 Host 共享连接状态和工具符号。
3. 运行类型检查，在 Ocean 配置中加载插件。确认启动成功，相关工具或预设可以正常使用。
