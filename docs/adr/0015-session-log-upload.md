---
status: accepted
date: unknown
area: session
decides: "Upload an eligible canonical Session-log suffix incrementally with official DeepSeek requests, subject to configuration and exclusions."
supersedes: []
superseded-by: []
---

# ADR-0015: Upload eligible Session logs incrementally

## Context

The official DeepSeek request extension can carry canonical Session events separately from model-input messages. The [package reference](../../packages/session/session-log-deepseek/README.md) describes its eligibility, acceptance and privacy constraints.

## Decision

When the mounted plugin is enabled and a request is eligible, contribute a bounded contiguous unaccepted Session-log suffix to an official DeepSeek request. Derive the watermark from durable acceptance events and advance it after HTTP 2xx. The plugin defaults to enabled in shipped profiles, but configuration can disable it, and registered exclusions can omit individual requests. Requests without a live Session, without eligible pending events, or blocked by an oversized or unserializable first pending event omit the field.

## Alternatives considered

No evidence of historical alternatives considered was found in the inspected sources.

## Consequences

Retries may resend an uncertain accepted range after a crash rather than skip events. Oversized events can stall later events, and the field carries canonical data without secret redaction. An exclusion skips only the current request, not events in the pending suffix; a later eligible request may upload them. Disabling affects subsequent requests, not already prepared payloads, and re-enabling resumes the unaccepted suffix. The field adds request bytes but is not model input. A gateway configured through `baseURL` receives the same data as the official endpoint; HTTP 2xx confirms endpoint acceptance only, not remote persistence or completion of the response stream.

## References

- [Session-log DeepSeek package](../../packages/session/session-log-deepseek/README.md)
- [DeepSeek wire extension](../deepseek-llm-api-wire-extensions.md)
