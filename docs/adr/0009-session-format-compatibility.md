---
status: accepted
date: unknown
area: session
decides: "Keep the Session format version when readers can safely preserve, ignore, or refuse changed data, and bump it when an effective discriminator cannot prevent unsafe interpretation."
supersedes: []
superseded-by: []
---

# ADR-0009: Session format compatibility and version

## Context

A structural type change does not by itself establish whether old and new readers interpret persisted Sessions safely. Session format versions also have different meanings from package, SQLite schema, projection state, and protocol versions. The [compatibility rules](../persistence-changes/README.md#compatibility-rules) require an assessment in both reader directions.

## Decision

Keep the Session format version when historical meaning remains readable and older readers safely preserve or ignore optional data, or refuse unsupported required data before execution, mutation, or recovery truncation. Bump the writer version when an effective discriminator cannot prevent unsafe interpretation. Acknowledgement and compatibility review remain required as specified by the owning rules.

## Alternatives considered

No evidence of alternatives considered was found in the available sources.

## Consequences

Safe evolution does not force migration for every structural edit, but reviewers must establish actual reader behavior rather than infer safety from types. Each format integer can contain a family of compatible representations; readers and the next outgoing migration must handle those variants because same-version reads bypass adjacent migrations. A version bump requires a separate increasing header transition and adjacent migration.

## References

- [Compatibility rules](../persistence-changes/README.md#compatibility-rules)
- [Version and release status](../session-format-status.md)
- [Format version procedure](../cookbook/adding-a-session-format-version.md)
