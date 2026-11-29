---
status: accepted
date: unknown
area: session
decides: "Keep the persistence-type compatibility baseline and ordered acknowledgements in the checkout rather than obtaining a comparison baseline from a Git ref or remote service."
supersedes: []
superseded-by: []
---

# ADR-0011: Persistence baseline in the checkout

## Context

Review needs a reproducible predecessor for each persistence root, including changes to roots shared across event types. The [persistence history](../persistence-changes/README.md#history-and-limitations) records an initial complete inventory and later per-root transitions.

## Decision

Use the initial checked-in inventory and each root's acknowledged predecessor and after schema as the current-tree history. Verify the source against that history locally, without a Git ref, remote service, or released checkout as its baseline. For an independent review of a PR transition, compare separately obtained base and head inventories.

## Alternatives considered

No evidence of alternatives considered was found in the available sources.

## Consequences

Local consistency verification needs no network or base branch, but it cannot reveal a transition already covered by an acknowledgement or establish human review. Competing successors to one predecessor must be ordered on integration; unrelated roots can advance independently.

## References

- [History and limitations](../persistence-changes/README.md#history-and-limitations)
- [Review cookbook](../cookbook/reviewing-persistence-type-changes.md#generate)
