---
status: accepted
date: unknown
area: docs
decides: "Maintain in-scope documentation in equally authoritative English and Simplified Chinese sibling pairs."
supersedes: []
superseded-by: []
---

# ADR-0008: Maintain bilingual documentation

## Context

Repository documentation serves people and agents inside and outside the company. Readers need equivalent technical information in English and Simplified Chinese, and maintainers need a way to detect incomplete or changed pairs. The [pairing contract](../i18n/README.md#the-pairing-contract) specifies the scope and verification mechanism.

## Decision

Maintain each in-scope document as English and Simplified Chinese siblings plus a consistency record; neither language has priority. Update and review the pair together. Respect the documented exclusions, including English-only ADRs, and the separate additional-language policy for selected user guides.

## Alternatives considered

No evidence of a documented historical comparison of alternatives was found in the reviewed sources.

## Consequences

Readers can use either language with equal authority, while maintainers update the counterpart and record consistency whenever paired content changes. Automated checks detect structural or recorded-content drift, but reviewers remain responsible for translation accuracy.

## References

- [Bilingual documentation](../i18n/README.md)
- [Scope and exclusions](../i18n/README.md#scope-and-exclusions)
