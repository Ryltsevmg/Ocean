---
status: accepted
date: 2026-12-02
area: schedule
decides: "Reserve the reminder identity and its member occurrences in the routed Schedule unit before Session admission."
supersedes: []
superseded-by: []
---

# ADR-0003: Recover Schedule delivery by its reserved message identity

## Context

An inbox insertion and its Schedule receipt belong to independent stores. A crash can leave a consumed reminder with no receipt. One recurring reminder can cover several tasks, each with its own receipt.

## Decision

Version 3 journals the reminder ID, destination, Session log offset, contents and original task occurrences in the same unit as the tasks. Recovery reads the committed insertion or an existing member receipt before it sends the reserved message again. Each task advances from the occurrence captured at reservation. A later descriptive edit keeps its new title and prompt while the receipt records the delivered prompt. A future replacement occurrence keeps its own deadline. Cooperating file-backed Hosts reload the routed unit under the shared writer lock before checking revisions, admitting reminders, or recovering receipts. Workspace placement releases the Schedule lock before entering Workspace and rechecks the current task under the lock before delivery. A subsequent manual request after its receipt is committed remains a separate invocation.

## Alternatives considered

- A separate storage domain would use its own backend route and could be omitted when backing up the Schedule unit.
- A deterministic ID based on a due time would lose the original membership of a partially committed batch and would not distinguish independent manual requests.

## Consequences

Each admission adds writes before enqueue and after receipt completion. Deployments can use the same backend and backup procedure. The first v3 write requires a v3 reader. An older Host needs the consistent backup taken before the upgrade.

## References

- [Schedule dispatch and lifecycle](../../packages/schedule/schedule/README.md#dispatch-and-lifecycle)
- [Schedule upgrade guide](../upgrade-guide/v1.1.4/schedule-admission-journal/guide.md)
