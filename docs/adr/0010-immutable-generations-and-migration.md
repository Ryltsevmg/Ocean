---
status: accepted
date: unknown
area: session
decides: "Preserve committed Session generations and migrate historical logs through adjacent conversions into a separately published successor."
supersedes: []
superseded-by: []
---

# ADR-0010: Immutable generations and migration

## Context

Persisted Sessions can outlive the writer that produced them. An alpha, beta, or release-candidate product publication also creates obligations for persisted data. Conversion must not destroy committed history, including when a conversion or publication fails. The [JSONL backend](../../packages/session/session-persistence-jsonl/README.md#reading-the-logs) selects the highest canonical generation.

## Decision

Runtime migration must not rename, overwrite, or delete committed generation paths, or rewrite committed events. Current write handles may append events and recover an interrupted tail. Repository snapshot fixtures follow their separate reviewed source-tree curation rules. Convert supported historical input through adjacent format stages without changing the source generation. A read open may return the converted logical Session without writing; a write open validates and publishes a current successor without overwriting the source before appending. Refuse an invalid or unsupported selected generation rather than falling back to an older one.

## Alternatives considered

No evidence of alternatives considered was found in the available sources.

## Consequences

Historical source bytes remain available after conversion failures, but storage accumulates generations and migration requires validation and publication work. Retained predecessors do not promise automatic fallback or downgrade support; unsupported mappings can be refused without publishing partial output.

## References

- [Format version procedure](../cookbook/adding-a-session-format-version.md)
- [JSONL persistence](../../packages/session/session-persistence-jsonl/README.md#reading-the-logs)
- [Version and release status](../session-format-status.md)
