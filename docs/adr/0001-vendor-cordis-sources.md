---
status: accepted
date: unknown
area: architecture
decides: "Keep pinned Cordis and foundation library source copies in vendor for the harness to audit and patch."
supersedes: []
superseded-by: []
---

# ADR-0001: Vendor Cordis sources

## Context

The harness depends on Cordis for plugin composition and lifecycle. The framework layer needs to be auditable and patchable while retaining an identifiable upstream source. The [vendor manifest](../../vendor/README.md) records upstream versions, source commits, and local modifications.

## Decision

Keep source copies of Cordis and its foundation libraries under `vendor/`, pinned to recorded upstream revisions. Maintain the divergence log and reapply or retire local changes when syncing upstream. Third-party dependencies of the vendored packages remain npm dependencies.

## Alternatives considered

- **Depend on these framework packages through npm instead of copying their source** — the vendor manifest states that source copies give the harness an auditable, patchable, pinned framework layer; it does not record a fuller historical comparison.

## Consequences

The framework can be inspected and patched in the repository. Maintainers must track upstream revisions, preserve licenses, maintain the local modification log, and verify updates after each sync.

## References

- [Vendored packages and sync procedure](../../vendor/README.md)
- [Cordis architecture](../architecture.md#cordis)
