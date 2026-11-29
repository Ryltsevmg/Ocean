---
status: accepted
date: unknown
area: testing
decides: "Use keyless recorded-session replay through shipped profiles to verify non-trivial visible changes."
supersedes: []
superseded-by: []
---

# ADR-0017: Verify visible behavior with recorded Sessions

## Context

Package tests and mocked components can pass while assembled profile behavior or the persisted transcript changes. Live model calls are not required for every deterministic regression run. The [testing policy](../testing.md#when-a-snapshot-test-is-required) defines the cases needing this tier.

## Decision

Non-trivial model-, protocol- or human-visible changes add or update a keyless recorded-session scenario in the same change. The scenario supplies recorded user input and normally derives replayed model response streams from the selected Session while the shipped profile runs; supported overrides can replace or patch the replay program. It compares the resulting Session and relevant visible output, and independently compares the expected workspace for mutating scenarios. Session-driven scenarios belong under `snapshots/`; other expected outputs remain owner-local. Agent-loop, Session lifecycle and `SessionEventMap` changes also update both SDK projections.

## Alternatives considered

No evidence of historical alternatives considered was found in the inspected sources.

## Consequences

Replay gives repeatable assembled evidence without a provider key, but it does not replace live-provider verification or establish the bytes of prepared provider extension fields. Fixture maintenance, normalization and record or refresh diffs require review, and historical generations retain their own format and ownership rules.

## References

- [Testing policy](../testing.md#when-a-snapshot-test-is-required)
- [Session snapshot support](../../packages/test-support/session-snapshot/README.md)
