---
status: accepted
date: 2026-12-02
area: workspace
decides: "Workspace mutations reload committed state and hold one process-released writer guard across the complete operation."
supersedes: []
superseded-by: []
---

# ADR-0001: Share Workspace writes across Hosts

## Context

Two Hosts can open the same [Workspace registry](../../packages/workspace/workspace/README.md). Publishing a complete file atomically protects readers from a torn write. It still lets a Host overwrite another Host's acknowledged change from an earlier snapshot. Registration and deletion span several writes with a recovery marker. A concurrent Host must distinguish a live mutation from a marker left by a dead writer.

## Decision

The registry acquires its backend's process-released writer guard before loading committed records or resolving a mutation. A contending Host waits for the guard and derives its operation from the latest snapshot, so it never retries external effects from an earlier attempt. The guard covers startup recovery and record, order, archive, and pin mutations. Committed archive follow-up runs after the guard is released. On the same Host, archive and restore requests for that Session wait for admission to finish. The JSON document and recovery marker keep their existing formats.

## Alternatives considered

- **Compare and replace each JSON write** — another process could take an open recovery marker for an interrupted mutation between two writes.
- **One writer per profile** — would prevent the overwrite but deny writes from a second supported Host.
- **Move Workspace state to a new SQLite database** — would put data migration and version interoperability on the critical path for preserving existing records.

## Consequences

Cooperating file-backed Hosts need a shared local filesystem with working SQLite file locks. The backend stores an adjacent guard file and SQLite releases its lock when its owner exits. Hosts import peer state before a mutation or follow opening. Event streams and running-session archive activity remain owned by the individual Host.

## References

- [Workspace registry](../../packages/workspace/workspace/README.md)
- [Storage domain](../../packages/storage/storage-domain/README.md)
