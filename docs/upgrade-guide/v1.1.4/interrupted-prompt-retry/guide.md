---
kind: upgrade-guide
description: "Repeating a prompt request after a Host crash can return session/prompt-outcome-unknown."
---
# Handle interrupted prompt requests

English | [中文](guide.zh.md)

## Change

Previously, clients repeating an accepted `session/prompt` request ID after a Host crash received an acknowledgement even when the model response was missing. The Host now returns `session/prompt-outcome-unknown` when it cannot confirm the result. The saved input remains available in the Session.

## Migration

1. Keep the original `requestId` when retrying `session/prompt`. The Host uses the logged input selection to retry eligible messages. See the [Session log field](../../../persistence-changes/2026-12-02-step-input-message-ids.md).
2. On `session/prompt-outcome-unknown`, stop automatic retries and show the conversation for review. Let the user decide whether to send a new request.
3. Confirm that receiving this error preserves the saved input and leaves the client idle.
