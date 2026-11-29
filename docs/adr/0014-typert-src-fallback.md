---
status: accepted
date: unknown
area: typert
decides: "Allow conservative SRC Remote dispatch for source Hosts while retaining generated strict Client contracts."
supersedes: []
superseded-by: []
---

# ADR-0014: Use a conservative Typert SRC fallback

## Context

A Host running from TypeScript source through tsx does not run the Typert compiler plugin. It still needs Remote dispatch in development, while Clients require generated types, codecs and registration values. The [API Gateway reference](../api-gateway.md#src-development-fallback) describes both paths.

## Decision

Use versioned decorator markers and explicit service bindings to construct a temporary Host-side SRC descriptor without starting a TypeScript program. Parse simple live parameter names, use registered lookup or Context providers where applicable, and otherwise validate only cycle-free JSON-safe data. SRC does not recover TypeScript schemas. Client Remote refuses SRC descriptors without strict codecs and uses generated artifacts; a withdrawn strict Host endpoint must not silently fall back to SRC.

## Alternatives considered

No evidence of historical alternatives considered was found in the inspected sources.

## Consequences

Source Host development can dispatch without compiler-time reflection, but SRC offers weaker validation and supports fewer parameter forms. A Remote contract change still requires regeneration of Client artifacts; rebuilding frontend source alone cannot discover the Host contract.

## References

- [SRC development fallback](../api-gateway.md#src-development-fallback)
- [Typert subsystem](../subsystems/typert.md)
