---
status: proposed
date: 2026-12-16
area: workspace
decides: "Introduce one ctx.git capability seam for status, staging, commits, pushes, and hook facts, and make ctx.worktrees the only worktree owner; migrate the Team writer checkout and its private-index commit onto both."
supersedes: []
superseded-by: []
---

# ADR-0004: One Git capability seam and one worktree owner

## Context

Git behavior has three independent owners. `workspace-changes` runs its own snapshot Git runner and index. The Team plugin creates writer worktrees and commits them through a private index with hooks disabled. The experimental worktree service already owns retained checkouts and archive cleanup, while the Forge panel exposes a second set of worktree actions. A model-facing Git operation would otherwise become a fourth implementation, each with different cancellation, output bounds, approval rules, and cleanup behavior.

The repository must stay outside a model Session's write reach without an explicit grant. A commit or push can run hooks, and a push can publish content the user did not review. At the same time, snapshot capture must keep writing objects without touching the user's branch, and Team commits need a stable identity for the agent's own worktree.

## Decision

One Host service, `ctx.git`, is the only consumer-facing Git capability. Its provider runs the resolved `git` executable through `ctx.subprocess` with bounded output, a per-command deadline, a scrubbed environment, and cancellation. The seam exposes `status`, `stage`, `unstage`, `commit`, `push`, and `hooksInfo`. Results distinguish an exit code from a transport failure; a nonzero command result is data, not an exception. `push` requires an explicit approval grant and is never implied by `commit`. `hooksInfo` reports the hooks that a commit or push would run so the caller can ask before enabling them; the default commit path disables hooks through `--no-verify`.

`ctx.worktrees` is the only owner of checkout creation, restoration, path accounting, and archive cleanup. Team writer tasks use it instead of creating checkouts themselves. Their private-index commit becomes `ctx.git.commit` against the writer path with an explicit intent record, so the branch, staged paths, hook policy, and cleanup have one implementation.

The first migration moves Team's writer checkout and commit caller; `workspace-changes` keeps its private snapshot runner until the seam exposes the tree-object and scratch-index operations it needs. That follow-up must preserve snapshot isolation: the seam never points the user's index or object store at a model-writable path.

Approval is per operation: a worktree creation grant does not grant `.git` writes, a commit approval does not grant push, and a push approval names the remote and branch it may publish. Cancellation and Host shutdown stop child processes; cleanup remains non-force and retains a checkout whose removal Git refuses.

## Implementation status

The `ctx.git` provider is implemented in `workspace-changes` with `status`, `stage`, `unstage`, `commit`, `push`, `hooksInfo`, `worktrees`, and the `commitScratch`/`updateRef`/`syncIndex` primitives, plus porcelain status parsing. Its tests cover command construction, approval refusal, status parsing, worktree parsing, hook lookup, and scratch-index commits.

The Team migration has not happened. `team-worktree.ts` still creates writer checkouts, pins `GIT_DIR` for a writer that may replace its `.git` file, rejects filters and partial indexes, and builds a private-index commit with branch compare-and-swap. `ctx.git` deliberately accepts no caller-provided environment, index, or object directory, so moving that flow requires explicit seam operations for a scoped administrative directory and a scratch index; exposing a caller-owned environment would defeat the scrub boundary. The review is also that `ctx.worktrees` is an optional experimental service, while Team must work in every profile that mounts the Team plugin.

The ADR therefore remains proposed. The scratch-index commit now exists in the seam and builds its tree without moving a ref. Team has not adopted it: the provider runs through the shared subprocess runner without Team's sandbox confinement or pinned administrative directory, and adoption would either lose that confinement or require caller-owned environment. The next migration slice is a sandbox-aware provider request for a scoped administrative directory and scratch index, then Team's commit caller and checkout creation move to it. Until both slices land, two Git implementations and two worktree owners remain.

## Alternatives considered

- A model-facing `git` tool over `ctx.shell` keeps no typed approval or cancellation contract and would let each caller choose its own flags.
- Extending `workspace-changes` into the general Git owner conflates read-only snapshot capture with repository mutation.
- A second worktree implementation inside Team preserves its current private-index behavior but leaves two cleanup and path-ownership models.
- Always disabling hooks avoids hook execution but hides a behavior the user may need to approve; reporting hook facts keeps the choice explicit.

## Consequences

Git callers depend on one service and one worktree owner. The provider must keep its approval, timeout, output, and environment rules stable; a caller cannot opt out of them. Team loses its private checkout implementation, and its commit flow gains an intent record and an approval boundary. `workspace-changes` remains a consumer of private Git runners until its snapshot-specific object operations are added, so the seam is not yet the only Git implementation in the process.

## References

- [Worktree service](../../packages/integrated/worktree/README.md)
- [Workspace changes and snapshots](../../packages/deliverables/workspace-changes/README.md)
- [Agent Team](../../packages/team/agent-team/README.md)
- [Architecture](../../docs/architecture.md#capability-seams)
