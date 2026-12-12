---
kind: upgrade-guide
description: "Plugin authors must import seven helpers from package subpaths."
---

# Update plugin imports

English | [中文](guide.zh.md)

## Change

The package roots no longer export these seven values. This affects plugins importing or re-exporting them. Cordis configuration and saved sessions require no edits.

| Previous import | New import | Values |
| --- | --- | --- |
| `@ocean/ocean-tools` | `@ocean/ocean-tools/pipeline` | `defineEffectTool`, `protectedEffect` |
| `@ocean/ocean-mcp-client` | `@ocean/ocean-mcp-client/review` | `connectionContractReviewerIn`, `createMcpToolContractScope` |
| `@ocean/ocean-agent-team` | `@ocean/ocean-agent-team/types` | `TeamOperationId` |
| `@ocean/ocean-workspace` | `@ocean/ocean-workspace/presets` | `workspacePresetDomainSpec`, `workspacePresetRecord` |

## Migration

1. Split mixed imports in your TypeScript or JavaScript files. Move only the listed names to the new paths. Keep the plugin itself at the package root.
2. Update any re-exports and rebuild the plugin against matching Ocean packages. Use the public paths above so the plugin and the Host share the same connection state and tool symbols.
3. Run your type checker and load the plugin in its Ocean profile. Verify that startup succeeds and that the affected tool or preset works.
