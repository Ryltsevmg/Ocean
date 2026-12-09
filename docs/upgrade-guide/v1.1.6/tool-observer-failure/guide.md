---
kind: upgrade-guide
description: "Tool result observer notification no longer repeats after a reporting failure."
---

# Handle tool result notification failures

English | [中文](guide.zh.md)

## Change

A throwing `tools/result` observer whose warning exporter also threw could cause finalization and notification to run again with an error result. Observer and reporting failures now leave the original result intact, and the remaining enumerated observers are invoked with it. If listener enumeration itself fails, the failure propagates without a second notification attempt; delivery is not guaranteed. A fallback diagnostic is best-effort when logging fails.

## Migration

1. In `tools/result` listeners and `finalizeContent` callbacks, remove any reliance on repeated calls or on an error result replacing a successful outcome after an observer reporting failure.
2. In code handling tool execution failures, treat an observer enumeration failure as an incomplete notification; inspect affected state before retrying. Test your listeners with a throwing observer and a failing log exporter, and confirm each receives at most one notification.
