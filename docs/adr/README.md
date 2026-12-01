# Architecture decision records

An ADR records why one durable design choice won: the forces in play, the decision, the alternatives it rejected, and what the choice costs later. The architecture and [subsystems](../subsystems/README.md) pages state what the code does today; an ADR is the page a reader opens to learn why it does that instead of something else, and whether that reason still stands.

Each record is one Markdown file with a YAML frontmatter block. The frontmatter is the index: every lookup below reads those few lines across all records without opening the bodies.

## Table of Contents

- [When to write one](#when-to-write-one)
- [Files and frontmatter](#files-and-frontmatter)
- [Statuses](#statuses)
- [Find a decision](#find-a-decision)
- [Write, supersede, amend](#write-supersede-amend)

-----

<a id="when-to-write-one"></a>
## When to write one

Write an ADR when a choice passes all three tests: it is hard to reverse, it would surprise a careful reader who lacks the context, and it involved a real trade-off. A choice that fails any test stays in the commit, the PR description, or the owning page's prose.

Other tiers keep their own records; link them instead of duplicating them. A bug's mechanism and the guardrails it motivated belong to a [post-mortem](../postmortem/README.md). An acknowledged persistence-type change belongs to a [persistence-change record](../persistence-changes/README.md). Migration steps for an externally perceptible break belong to an [upgrade guide](../upgrade-guide/). An ADR covers the design choice behind such a change only when that choice passes the three tests.

Record only decisions that are executed or agreed with a named owner. An idea that nobody has committed to is not an ADR.

<a id="files-and-frontmatter"></a>
## Files and frontmatter

Records live in this directory as `NNNN-slug.md`, where `NNNN` is the next number after the highest existing one and `slug` is a unique lowercase `[a-z0-9-]` phrase. Numbers are never reused. In prose, refer to a record by its id `ADR-NNNN`. Records are English-only and [excluded from bilingual pairing](../i18n/README.md#scope-and-exclusions); [`verify-md-wrap`](../../scripts/verify-md-wrap.ts) and [`verify-md-links`](../../scripts/verify-md-links.ts) still check them, so keep one paragraph on one physical line and every relative link resolvable. Cite pull requests as `#N`, never by commit hash.

Every record opens with this frontmatter; [TEMPLATE.md](TEMPLATE.md) carries the body skeleton.

| Field | Content |
|---|---|
| `status` | `proposed`, `accepted`, `superseded`, or `deprecated`; see [Statuses](#statuses) |
| `date` | Decision date as `YYYY-MM-DD`, or `unknown` when the date cannot be established |
| `area` | One package group name from [packages/README.md](../../packages/README.md), or `architecture`, `testing`, `docs`, `process` for cross-cutting choices |
| `decides` | One sentence stating what was chosen; this line is the registry entry |
| `supersedes` | List of the `ADR-NNNN` ids this record replaces; `[]` when it replaces none |
| `superseded-by` | List of the `ADR-NNNN` ids that replace this record; `[]` while it is current |

<a id="statuses"></a>
## Statuses

| Status | Meaning |
|---|---|
| `proposed` | Agreed with a named owner but not yet executed; not current architecture |
| `accepted` | Executed in this repository; the current reason behind the owning page's behavior |
| `superseded` | Replaced by the record named in `superseded-by`; the file stays and its body is frozen |
| `deprecated` | No longer current and nothing replaces it; the file stays and its body is frozen |

A `proposed` record becomes `accepted` in the same pull request that lands the change. An `accepted` record becomes `superseded` or `deprecated` only through the steps in [Write, supersede, amend](#write-supersede-amend).

<a id="find-a-decision"></a>
## Find a decision

Each pattern reads the frontmatter only; the `[0-9]*.md` shell glob skips this page and the template.

- The whole registry, status and decision lines with filenames: `grep -HnE "^status:|^decides:" docs/adr/[0-9]*.md`.
- Every record for one area: `grep -l "^area: session$" docs/adr/[0-9]*.md`; replace `session` with the area name. The `$` keeps `session` from matching `session-query`.
- Records still open or current: `grep -nE "^status: (proposed|accepted)" docs/adr/[0-9]*.md`.
- The replacement chain of a record: `grep -nE "^supersedes:.*ADR-0003|^superseded-by:.*ADR-0003" docs/adr/[0-9]*.md`.

Open the file for the reasoning: `Context` explains the forces, `Decision` states the rule, `Alternatives considered` says what lost and why, `Consequences` says what the choice makes harder, `References` names the pull request.

<a id="write-supersede-amend"></a>
## Write, supersede, amend

1. Copy the template to the next number: `cp docs/adr/TEMPLATE.md docs/adr/NNNN-slug.md`.
2. Replace every placeholder. Set `status: accepted` when the decision is already implemented or the same pull request implements it; otherwise leave `proposed`. For a retrospective record, link the evidence for current behavior and the rationale; use `date: unknown` if the decision date is not established. Write frontmatter as specified above, because the search patterns depend on its spelling.
3. To supersede, create the new record with the old id in `supersedes`, and in the old record set the new id in `superseded-by` and `status` to `superseded`. Do that in the same pull request as the new record.
4. State the resulting behavior on the owning architecture, subsystems, or package README page and link the ADR from it in the same pull request; the ADR holds the why, the page holds the what.
5. A pull request that changes or retires an accepted decision updates its record in the same pull request. For a replacement, follow step 3; for a retirement without replacement, set `status: deprecated` and append a dated explanation. An accepted record whose decision and amendments no longer match the repository is a defect, not history.
6. Run `pnpm run test:docs`.

Never rewrite `Context`, `Decision`, or `Alternatives considered` of an `accepted` record. A clarification that leaves the decision unchanged appends a dated `## Amendment YYYY-MM-DD` section; read amendments together with the original. A changed decision needs a new record that supersedes the old one.
