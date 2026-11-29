---
status: accepted
date: unknown
area: architecture
decides: "Bind plugin registrations to Cordis effects or listeners so disposal reverses contributions."
supersedes: []
superseded-by: []
---

# ADR-0006: Make registrations reversible

## Context

Plugins contribute tools, prompt sections, providers, and listeners to a shared context. Reload or teardown must remove an unloaded plugin's contributions rather than retain stale state. The [Cordis primer](../cordis-primer.md#cordis-in-five-ideas) describes registrations as reversible effects.

## Decision

Make each registration a lifecycle-owned effect through `ctx.effect()` or `ctx.on()`, or use a Cordis helper that supplies the disposer. Registry registration returns a disposer directly or through its documented handle. Keep related work in one effect when disposal order matters.

## Alternatives considered

No evidence of a documented historical comparison of alternatives was found in the reviewed sources.

## Consequences

Plugin unload and replacement can unwind contributions. Authors must retain appropriate cleanup ownership and test registration disposal; ordering-sensitive cleanup requires deliberate grouping.

## References

- [Cordis practical rules](../cordis-primer.md#practical-rules)
- [Cordis architecture](../architecture.md#cordis)
- [Registration convention](../../AGENTS.md#conventions)
