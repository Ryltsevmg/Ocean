---
status: accepted
date: unknown
area: session
decides: "Serve client-rendered Session state through registered projections and use cold reads only when no projection covers the data."
supersedes: []
superseded-by: []
---

# ADR-0012: Client projections and cold reads

## Context

Independent pulled and pushed computations of Session state can diverge, and full-log reads on cache misses make a slow path routine. The [Session rules](../defensive-patterns/conversation-and-session.md#projection-is-the-only-read-and-compute-path) distinguish client rendering from host access.

## Decision

Client-rendered Session-derived values arrive through projection reads at the render position; new in-Session computations register projection units. Consult an available projection cache before the original log. A cache miss or stale non-equivalent row is explicit rather than an automatic full-log fallback; a cold read is available when no projection covers the data. This is not a blanket prohibition on host cold reads.

## Alternatives considered

- **Full-log reads for small Sessions** — the documented exception was removed; it does not justify a size-based fallback.

## Consequences

One published value avoids competing client computations and limits repeated foreground log reads. Projection definitions and their state versions require maintenance, and callers must represent misses explicitly instead of silently substituting a potentially inequivalent value.

## References

- [Conversation and Session rules](../defensive-patterns/conversation-and-session.md#cold-reads-are-the-last-resort)
- [Session projection registry](../../packages/session/session-projection/README.md)
