---
status: accepted
date: unknown
area: architecture
decides: "Use @deepseek-ai package names for the vendored Cordis framework and foundation libraries."
supersedes: []
superseded-by: []
---

# ADR-0002: Rescope vendored packages

## Context

Harness packages depend on the vendored framework as peers. The [rescope reference](../rescope.md) explains that releasing this layer under upstream package names would occupy names that belong to upstream projects.

## Decision

Use the `@deepseek-ai` package scope for vendored Cordis packages and update their package references consistently. Preserve upstream runtime identifiers, directory names, source-version records, and dependency ranges as described in the rescope reference; the vendored package manifest version is the harness release version.

## Alternatives considered

- **Release the vendored layer under upstream names** — this would occupy upstream names on the registry, according to the rescope reference.

## Consequences

Consumers and module declarations use the scoped names. Maintainers must reapply the mapping after upstream syncs and keep the mapping and generated artifacts consistent. The rescope changes package identity, not unrelated runtime identifiers.

## References

- [Vendored package rescope](../rescope.md)
- [Vendor manifest and local modification V17](../../vendor/README.md#local-modifications)
