---
status: accepted
date: unknown
area: architecture
decides: "Model a swappable capability using Service Definition, Service Provider, and Consumer roles."
supersedes: []
superseded-by: []
---

# ADR-0005: Model capability service roles

## Context

Ocean needs to replace capability implementations without changing their consumers. The [glossary](../glossary.md#capability-seam) defines the three roles and gives shell execution as an example.

## Decision

A capability seam comprises a Service Definition, one or more Service Providers, and one or more Consumers. The Service Definition is a Cordis `Service` owning its context key, not a TypeScript `interface`. A package may combine roles when they are one concern; split roles into packages when they evolve independently. A single role alone is not the complete capability.

## Alternatives considered

No evidence of a documented historical comparison of alternatives was found in the reviewed sources.

## Consequences

Consumers can use a shared service while a composition selects a provider. Maintainers must design the definition for all current consumers and coordinate changes across the roles; splitting packages without independent needs adds unnecessary maintenance.

## References

- [Capability seam glossary](../glossary.md#capability-seam)
- [Capability seams in the architecture](../architecture.md#capability-seams)
- [Shell service definition](../../packages/shell/shell/README.md#design-philosophy)
