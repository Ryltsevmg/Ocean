---
kind: upgrade-guide
description: "Concurrent Host writes to a shared JSON unit can return an explicit ownership or revision conflict."
---

# Sharing storage between Host processes

English | [中文](guide.zh.md)

## Change

Workspace, Schedule and other whole-unit JSON writers detect a competing commit. The losing operation returns `unit-owned` or `write-conflict`. A stale handle rejects further reads and writes after detecting a revision conflict. Cooperating executors can reserve a domain for its entire lifetime.

## Migration

1. Stop all Host processes sharing the storage root before upgrading them. A previous runtime can overwrite a file without checking its revision.
2. Start the upgraded Host processes. On `write-conflict`, close and reopen the affected domain or restart that Host. Inspect the saved changes before submitting another operation. On `unit-owned`, identify the active owner.
3. Keep lock directories in place. For an exclusive per-record domain, back up its unit file and the referenced generation together while the Host is stopped. Verify the expected records after reopening. See the [JSON backend](../../../../packages/storage/storage-json/README.md).
