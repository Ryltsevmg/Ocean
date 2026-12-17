---
status: accepted
date: 2026-12-16
area: workspace
decides: "Introduce one ctx.git capability seam for status, staging, commits, pushes, hook facts, and Team ephemeral checkouts; keep ctx.worktrees for retained user-facing checkouts."
supersedes: []
superseded-by: []
---

# ADR-0004: One Git capability seam and one worktree owner

## Context

Git behavior has three independent owners. `workspace-changes` runs its own snapshot Git runner and index. The Team plugin creates writer worktrees and commits them through a private index with hooks disabled. The experimental worktree service already owns retained checkouts and archive cleanup, while the Forge panel exposes a second set of worktree actions. A model-facing Git operation would otherwise become a fourth implementation, each with different cancellation, output bounds, approval rules, and cleanup behavior.

The repository must stay outside a model Session's write reach without an explicit grant. A commit or push can run hooks, and a push can publish content the user did not review. At the same time, snapshot capture must keep writing objects without touching the user's branch, and Team commits need a stable identity for the agent's own worktree.

## Decision

One Host service, `ctx.git`, is the only consumer-facing Git capability. Its provider runs the resolved `git` executable through `ctx.subprocess` with bounded output, a per-command deadline, a scrubbed environment, and cancellation. The seam exposes `status`, `stage`, `unstage`, `commit`, `push`, and `hooksInfo`. Results distinguish an exit code from a transport failure; a nonzero command result is data, not an exception. `push` requires an explicit approval grant and is never implied by `commit`. `hooksInfo` reports the hooks that a commit or push would run so the caller can ask before enabling them; the default commit path disables hooks through `--no-verify`.

`ctx.worktrees` remains the owner of retained user-facing checkout creation, restoration, path accounting, and archive cleanup. Team writer and reviewer checkouts are ephemeral, need a branch compare-and-swap, and live under the repository's administrative directory; adding them to `ctx.worktrees` would make every profile mount an optional, archive-oriented service. `ctx.git` therefore owns those ephemeral checkouts through `addWorktree` and the private-index commit through `commitScratch`, `updateRef`, and `syncIndex`. Both paths use one bounded Git runner; Team keeps only its path, filter, symlink, and index validations.

Team's writer and reviewer checkout callers and its commit caller now use `ctx.git`. `workspace-changes` keeps its private snapshot runner because turn snapshots need tree-object and scratch-index isolation rather than consumer-facing mutations; the seam never points the user's index or object store at a model-writable path.

Approval is per operation: a worktree creation grant does not grant `.git` writes, a commit approval does not grant push, and a push approval names the remote and branch it may publish. Cancellation and Host shutdown stop child processes; cleanup remains non-force and retains a checkout whose removal Git refuses.

## Implementation status

`ctx.git` is provided from the base bundle by `workspace-changes/startup`. It exposes `status`, `stage`, `unstage`, `commit`, `push`, `hooksInfo`, `worktrees`, `addWorktree`, `removeWorktree`, and the `commitScratch`/`updateRef`/`syncIndex` primitives. A sandbox scope pins the Session, workspace root, administrative directory, and work tree, and refuses partial enforcement.

Team writer commits use the seam under that scope; Team writer and reviewer checkouts use `addWorktree`. The old private-index implementation and the direct `git worktree add` calls are gone. `ctx.worktrees` remains the retained-checkout owner for user-facing worktrees, as the decision records. `workspace-changes` keeps its private snapshot runner for turn diffs because that path writes isolated objects and does not move refs.

## Alternatives considered

- A model-facing `git` tool over `ctx.shell` keeps no typed approval or cancellation contract and would let each caller choose its own flags.
- Extending `workspace-changes` into the general Git owner conflates read-only snapshot capture with repository mutation.
- A second worktree implementation inside Team preserves its current private-index behavior but leaves two cleanup and path-ownership models.
- Always disabling hooks avoids hook execution but hides a behavior the user may need to approve; reporting hook facts keeps the choice explicit.

## Consequences

Git callers depend on one service. The provider must keep its approval, timeout, output, and environment rules stable; a caller cannot opt out of them. Team loses its private checkout and commit implementations and gains the seam's intent and sandbox boundary. Retained user checkouts stay with `ctx.worktrees`; ephemeral Team checkouts stay with `ctx.git`. `workspace-changes` still owns the private snapshot runner, so the seam is not the only Git implementation in the process.

## References

- [Worktree service](../../packages/integrated/worktree/README.md)
- [Workspace changes and snapshots](../../packages/deliverables/workspace-changes/README.md)
- [Agent Team](../../packages/team/agent-team/README.md)
- [Architecture](../../docs/architecture.md#capability-seams)
