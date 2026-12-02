---
status: accepted
date: 2026-12-02
area: client
decides: "Recover an unconfirmed submission by its original Host and request ID. Resuming an idle queue requires a separate user action."
supersedes: []
superseded-by: []
---

# ADR-0002: Recover unconfirmed prompts across client restarts

## Context

A Host can record a prompt and lose its reply before the client knows it was accepted. A Desktop remote view has a temporary Chromium partition, and a machine can be reached at several addresses. A separate ambiguity arises when a Host restarts with an idle queue. An acknowledged Stop followed by a crash during cancellation can leave the same journal as an unexpected crash.

## Decision

The client saves the original request ID, delivery mode, text and file receipts before sending. Desktop main chooses the storage namespace from the authenticated renderer's Host identity. Local profiles use their canonical profile directory. New ordinary Desktop drafts use this scope from their first edit. Each persisted edit has a fresh revision. Clearing the editor after acknowledgement compares its observed revision with the private record under the same writer lock. Another editor can change its document and return to the same text without losing it to the earlier acknowledgement. Existing browser drafts carry no Host identity. When the current Host has no private draft, Desktop can show the older browser draft without assigning it to that Host. An explicit submission transfers a matching older copy after the private store confirms the write. The client offers an explicit retry and uses the original request ID on every attempt.

A separate user action resumes the existing queue in delivery order. Retrying a receipt or reconnecting to the Host leaves a stopped queue parked.

## Alternatives considered

- Saving only the editor text leaves a restarted client without the identity needed to recover a Host acknowledgement.
- Persisting the entire remote Chromium partition would also retain cookies and unrelated origin data after logout.
- Inferring permission to resume from the interrupted turn cannot distinguish a crash during Stop from a crash during ordinary execution.

## Consequences

The exact prompt remains recoverable while its Host holds any unconsumed upload receipts. An expired receipt requires the user to attach the file again. Desktop owns a small store per Host and must remove its records when the user forgets a machine. A stopped queue requires an explicit user gesture even when an unexpected exit caused the stop.

## References

- [Desktop Host attachment and storage](../../apps/desktop/README.md)
- [Conversation input and recovery](../../packages/client/ui-conversation/README.md)
