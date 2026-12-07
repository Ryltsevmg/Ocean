---
status: accepted
date: 2026-12-02
area: storage
decides: "Exclusive JSON domains publish compatible single-file data and individual record updates through a generation pointer."
supersedes: []
superseded-by: []
---

# ADR-0001: Owned JSON records

## Context

An executor must read pending work only after acquiring ownership. Rewriting every completed task body for each change makes the cost of a transition depend on unrelated history. Existing single-file boards must reopen without silently losing records on a failed upgrade.

## Decision

The exclusive JSON reader validates legacy data before the first mutation. It publishes an immutable base and the first change through an atomic generation pointer. Subsequent mutations write individual records. A permanent SQLite sidecar supplies an operating-system-released write reservation on supported runtimes.

## Alternatives considered

- The ordinary per-record cache treats malformed records as absent. A lost task or receipt changes which effects a worker will execute.
- Requiring the SQLite storage backend for every board would require operators to reroute existing JSON domains and coordinate a separate transfer of their records.
- A file recording a process ID would require handling stale IDs and racing reclaimers on each supported platform.

## Consequences

A version transition may retain an old generation. Backups must include the file that names the active generation and the directory it references. Cooperating processes must keep the sidecar directory in place.

## References

- [JSON storage](../../packages/storage/storage-json/README.md)
- [Domain ownership](../../packages/storage/storage-domain/README.md)
