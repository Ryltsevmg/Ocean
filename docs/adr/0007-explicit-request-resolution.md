---
status: accepted
date: unknown
area: architecture
decides: "Resolve request defaults and caps explicitly before execution at package boundaries."
supersedes: []
superseded-by: []
---

# ADR-0007: Resolve requests explicitly

## Context

Optional request fields need implementation-specific defaults and limits. Hidden defaults in execution make the values applied by a provider harder for callers to see. The [shell service](../../packages/shell/shell/README.md#requests-and-resolved-specs) demonstrates a request/spec split.

## Decision

At package boundaries, make the owning implementation resolve a request to an explicit specification before execution. Apply defaults and caps in that resolution step rather than adding hidden fallback defaults inside the execution method. The shell executor exposes `resolve(request)` and accepts the resulting specification in `execute`.

## Alternatives considered

- **Apply defaults implicitly during execution** — the shell design identifies hidden fallbacks inside implementations as the behavior the explicit split avoids; the reviewed sources do not record a fuller historical comparison.

## Consequences

Callers can inspect and pass resolved values, while providers retain ownership of their defaults and caps. The extra resolution step and request/spec types must remain aligned with execution behavior.

## References

- [Shell request and specification](../../packages/shell/shell/README.md#requests-and-resolved-specs)
- [Shell service interface](../../packages/shell/shell/src/index.ts)
- [Package-boundary convention](../../AGENTS.md#conventions)
