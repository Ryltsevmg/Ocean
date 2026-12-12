---
kind: upgrade-guide
description: "DeepSeek and pi-ai now report invalid completed tool arguments separately and retry them by default."
---

# Retry invalid tool arguments

English | [中文](guide.zh.md)

## Change

DeepSeek and pi-ai previously reported invalid JSON or a non-object value in completed tool arguments as `MALFORMED_RESPONSE`. They now emit `INVALID_TOOL_ARGUMENTS` before dispatching any call from that response. The default normal policy shares five retries across eligible failures. Extra requests can incur charges. Truncated output keeps its token-limit reason.

## Migration

1. In your provider's `cordis.yml` configuration, check `retryPolicy.retryableCodes`. If you explicitly retry `MALFORMED_RESPONSE` and want to keep retrying invalid arguments, add `INVALID_TOOL_ARGUMENTS`. To preserve the previous normal defaults, explicitly list only `EMPTY_RESPONSE`, `RATE_LIMIT`, `SERVER`, `TIMEOUT` and `TRANSPORT`.
2. Update failure handlers to recognize both codes when reading historical sessions. Leave saved logs unchanged.
3. Reopen the provider's retry settings and confirm **Invalid tool arguments** matches your selection. With a simulated invalid response followed by success, check for one failed attempt and one retry when enabled, and no tool execution from the failed response.
