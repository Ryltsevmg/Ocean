---
status: accepted
date: unknown
area: architecture
decides: "Launch supported Node applications through named ocean profiles and ordered patches."
supersedes: []
superseded-by: []
---

# ADR-0004: Launch through ocean profiles

## Context

Ocean composes its plugin tree from profiles, bundles, and patches. Application launch and SDK clients need a consistent composition path while preserving deployment-specific plugin selection. The [application launch architecture](../architecture.md#application-launch) identifies supported entry points and exceptions.

## Decision

Launch supported Node applications through named `ocean` profiles. Express custom plugin composition through profiles and ordered patch files rather than another executable or a caller-supplied inline application tree. Vendored CLIs, build-only and test-only executables, and direct in-process plugin mounting are outside the application-launch rule.

## Alternatives considered

No evidence of a documented historical comparison of alternatives was found in the reviewed sources.

## Consequences

Launchers and SDKs use the shared profile composition path; users customize it through layers and patches. New application entry points must conform to that route, and the entrypoint check classifies executables to detect bypasses.

## References

- [Application launch](../architecture.md#application-launch)
- [Profiles and bundles](../architecture.md#profiles-and-bundles)
- [Application entrypoint check](../../scripts/verify-application-entrypoints.ts)
