---
status: accepted
date: unknown
area: architecture
decides: "Own remote business capabilities in their own services and keep API infrastructure generic."
supersedes: []
superseded-by: []
---

# ADR-0013: Separate Remote services by business capability

## Context

A single Remote service holding unrelated capabilities couples changes to their activation policies and business rules. The [Remote and API rules](../defensive-patterns/remote-and-api.md) distinguish business ownership from generic transport and Session orchestration.

## Decision

A new remote business capability belongs to a separate service object or package, regardless of caller count; a moved endpoint moves to its new owner. `packages/api` retains generic transport, dispatch and Session lifecycle, while business decisions remain in their owning package and reach the infrastructure through registration or projected data. Session event streams and other data protocols retain their separate registration model.

## Alternatives considered

- **Grow a shared service with methods for unrelated business domains** — this couples independent changes and leaves one object responsible for unrelated policies.

## Consequences

Capabilities can evolve under their own owners, at the cost of more services and explicit registration. This decision does not resolve the conflicting guidance on decorated forwarding adapters in the [review rule](../defensive-patterns/remote-and-api.md#remote-marks-capability-methods) and the [cookbook](../cookbook/adding-a-remote-api.md).

## References

- [Remote and API rules](../defensive-patterns/remote-and-api.md)
- [API Gateway boundaries](../api-gateway.md#boundaries)
- [Adding a remote API](../cookbook/adding-a-remote-api.md)
