---
status: accepted
date: unknown
area: goal
decides: "Persist goal progress but keep automatic continuation activation process-local and disarmed on session start."
supersedes: []
superseded-by: []
---

# ADR-0016: Keep goal activation process-local

## Context

A long-running objective must survive replay, resume, fork and restart, but durable state and permission to start another autonomous round are different questions. The [goal service](../../packages/goal/goal/README.md) owns the distinction.

## Decision

Record goal phase, revisions and admitted-round progress in the Session log. Keep armed or disarmed continuation authority in a process-local per-session cache, not in durable events. Every session-start edge disarms an active goal; explicit resume rearms an eligible goal. Pause, completion, blocking and clear disarm continuation.

## Alternatives considered

No evidence of historical alternatives considered was found in the inspected sources.

## Consequences

A resumed or forked Session retains its objective without unexpectedly restarting automatic work. Continuation requires an explicit resume after a start edge, and consumers must observe live activation separately from the durable phase. The goal service stores state; a separate consumer schedules continuation.

## References

- [Goal service](../../packages/goal/goal/README.md#what-survives-and-what-does-not)
- [Goal subsystem](../subsystems/goal.md)
