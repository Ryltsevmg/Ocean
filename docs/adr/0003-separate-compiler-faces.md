---
status: accepted
date: unknown
area: architecture
decides: "Compile Host and Client as separate TypeScript faces with explicit face-specific references."
supersedes: []
superseded-by: []
---

# ADR-0003: Separate compiler faces

## Context

Host and Client declaration-merge the Cordis `Context` under some of the same keys with different service types. Including both sets in one TypeScript program creates collisions, although module resolution itself does not. The [project layout](../development.md#typescript-project-layout) describes the aggregate programs and exceptions.

## Decision

Keep Host and Client in separate aggregate programs. Packages requiring both compiler faces expose face-specific leaf configurations and a solution-only root. Repository-wide programs select a face configuration rather than flattening the solution root into one program; shared leaves remain referenced by both aggregates where required.

## Alternatives considered

- **Combine the aggregates into one TypeScript program** — the documented `Context` declaration merges collide in that program.

## Consequences

Both faces can type-check without conflicting merges, but split packages and their consumers must select matching leaf references. The build must respect face ordering where outputs are shared, and the project-reference checks must preserve the split.

## References

- [TypeScript project layout](../development.md#typescript-project-layout)
- [Compiler-face convention](../../AGENTS.md#conventions)
