---
kind: upgrade-guide
description: Live MCP tool contract changes no longer replace registered tools automatically.
---

# MCP tool contract changes
English | [中文](guide.zh.md)

## Change

The MCP client no longer accepts changes to the first validated tool contract during background refresh or automatic reconnect. Tools are withheld when a contract cannot be verified. Tool descriptions above 16,384 UTF-8 bytes are not admitted.

## Migration

1. For a managed server that intentionally changes tools, open **Settings → Plugins → MCP tool changes** and load the review.
2. Compare the previous and proposed definitions, then choose **Approve this exact revision**. If the proposed content is unavailable or changes again, do not approve until a complete current review is available.
3. Check that the entry reports connected and exposes only the intended tool set. For an unmanaged Cordis configuration, inspect the server change out of band before intentionally replacing its entry. A complete Host restart does not preserve the in-memory pin.
