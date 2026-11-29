---
status: accepted
date: unknown
area: testing
decides: "Resolve static gates and tests to source, and declare dependencies when a check consumes built artifacts."
supersedes: []
superseded-by: []
---

# ADR-0018: Separate source and artifact verification

## Context

Loading source and stale built copies of workspace modules in one test process can create duplicate singleton instances and misleading results. The [development guide](../development.md#typescript-project-layout) describes the build and resolution arrangement.

## Decision

Static analysis and tests resolve workspace imports through the base TypeScript paths map to `src` and must pass on a clean tree. Checks that consume built `lib/` artifacts declare that dependency explicitly. Generated Host-for-Client Remote declarations are a deliberate exception: public checks prepare them before use, while contracts-ready internal checks rely on their invoking gate.

## Alternatives considered

No evidence of historical alternatives considered was found in the inspected sources.

## Consequences

Source checks avoid mixing stale artifacts with current modules, but cannot establish that published entries work. Built subprocesses and artifact smokes remain separate evidence and require current build output.

## References

- [Testing resolution policy](../testing.md#test-resolution-source-plane-only)
- [TypeScript project layout](../development.md#typescript-project-layout)
