---
description: "Task-board and result-draft tools with shared-task guidance for Team-enabled Sessions."
kind: "package-reference"
---

# @ocean/ocean-tool-agent-team

English | [中文](README.zh.md)

## Summary

This package lets every agent in a subagent tree create, claim, and complete shared tasks, and carry a task result through owner submission, reviewer assignment, and preliminary review. It adds task and draft schemas plus shared-board guidance. Ordinary subagent controls own discovery, messaging, interruption, and inbox waiting. The base bundle loads the service and tools; new Sessions default to Team mode off. Built-in team presets load the `./teamwork` plugin to initialize coordinators and limit specialist tools by role.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Lead may supply remaining limitations and an account of user decisions in `team_draft_accept` through `limitations` and `user_decisions`. Each accepts up to 16,384 characters. Neither authorizes external actions. After rework, supply changed evidence or ask the owner how to resolve the finding before submitting again.

Team tools are available to each model step only while the root Session enables Team mode. Prompt providers read the same selection when evaluated. Ordinary subagent controls remain available.

Mount this package with `@ocean/ocean-agent-team` when models need the shared board. The root and descendants receive identical task schemas and task policy.

### When to choose it

Choose it whenever the Team domain is mounted and models should use the board; without it, the board is reachable only through `ctx.agentTeams`. Teammates are created and reached through the standard `subagent`, `subagent_fork`, `send_message`, `list_agents`, and `interrupt_agent` tools, so the composition also needs `@ocean/ocean-tool-subagent` and `@ocean/ocean-tool-subagent-control`.

### Smallest working example

The plugin takes no configuration; mount it beside the Team domain as in the [agent-team setup](../agent-team/README.md#smallest-working-setup):

```yaml
- id: tool-agent-team
  name: '@ocean/ocean-tool-agent-team'
```

A row that sets `interrupt`, `freshProvider`, or `forkProvider` does not activate, and ocean names the key in its startup warning. The [upgrade guide](../../../docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.md) maps the removed tools and keys to their replacements, and the generated [configuration catalog](../../../docs/config-catalog.md#oceanocean-tool-agent-team) records the empty configuration.

Ask the Lead to start a subagent to review the diff, add a review task, and wait for its result. The `description` explains the subagent’s work; the returned name addresses it.

### What the model can do

The task tools complement the ordinary subagent controls:

- **Manage the task board** — `team_task_create`, `team_task_list`, `team_task_get`, and `team_task_update` add, browse, read, and update shared tasks. Waiting tasks follow priority order. A missing priority means normal. Intake retry identities and writer shutdown records stay on the Host. `team_plan_publish` publishes the complete plan for one user request as one change; the request text must match a human message after NFC and whitespace normalization.
- **Commit an assigned change locally** — Only the active engineer with an assigned worktree can use `team_task_commit`. Supply the task id, revision, full `headSha` as `expected_sha`, exact relative file paths and a message. The commit advances the task revision and requires fresh review and acceptance. Nothing is pushed. If the result is uncertain or `commitPendingSha` is present, compare `team_task_get` with Git before taking further action.
- **Pause the Team** — `team_pause` lets the root stop or resume new subagent assignments with a durable fact; running children, board reads and ordinary board changes continue (writer replacement, owner start and writer-task reopen refuse with `TEAM_PAUSED`), and resuming needs an explicit call with `paused: false`. After a confirmed `stopTeam`, only the user can resume through the non-tool `setPaused`; `team_pause` is refused with `TEAM_USER_REQUIRED`.
- **Carry a result through review** — `team_draft_submit` records the owner's immutable result snapshot, `team_draft_assign_reviewer` lets the Lead assign an independent reviewer, `team_draft_review` records the reviewer's preliminary conclusion and optional blocking findings, `team_draft_accept` records the Lead's version decision for one exact combination, and `team_draft_get` reads the current facts with staleness marks.
- **Wait for inbox input** — `wait_agent` belongs to `@ocean/ocean-tool-subagent-control` and remains available without this package.
- **Create and reach teammates** — `subagent`, `subagent_fork`, `send_message`, `list_agents`, and `interrupt_agent` come from the subagent tool packages and are unchanged by this package.

Task `owner` arguments accept the names that `list_agents` shows: `lead`, a full name such as `reviewer/checker`, or a Session id. Task results report `owner` as that name, or as the Session id when the owner has no name; `unowned: true` filters tasks without an owner, while `unowned: false` selects assigned tasks. The `owner` and `unowned` filters cannot be combined. The Team service authorizes `ownerId` Session ids and saves the full name in `ownerName` at assignment. The root may reassign to itself or any reachable continuable descendant; historical roster records grant no authority. Other agents claim ready tasks themselves. Updates enforce ownership and revision checks. Host checkout metadata stays off model-facing task results.

### What success and failure look like

Task and draft tools return compact JSON views. Stale revisions, unauthorized actions, and unready tasks return errors.

`team_task_create`, `team_task_update`, `team_task_commit`, `team_pause`, `team_plan_publish`, `team_draft_submit`, `team_draft_assign_reviewer`, `team_draft_review`, and `team_draft_accept` run only through the registry executor. Once a change was appended, a cancelled call, a result that policy, middleware, or a failing post-execute listener authored, or a program that hides the call's result ends in the fixed disclosure `Outcome unknown. Check the affected state before retrying.` (`TOOL_EFFECT_OUTCOME_UNKNOWN`). Read the board before retrying. Only the genuine unconfirmed-persistence failure keeps its actionable message, and only while the result carries it unchanged. `team_pause` reports `TEAM_PAUSE_PERSISTENCE_UNCONFIRMED` for an appended pause whose durability is unknown; the pause already acts, and a repeat of the stored value flushes without a duplicate event.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the adapter and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The adapter is built on four commitments:

- **Session-selected tools.** Shared tool registrations select availability from each caller’s root Session; the service resolves tree authority when called.
- **One tool family.** Team registers no messaging, listing, or interruption tool; the standard subagent tools serve Leads and teammates alike.
- **Declared results, compact JSON.** Every tool declares its complete result schema and renders that value as compact JSON, so the compiler checks `execute` against what the model is promised and no result spends tokens on indentation.
- **The domain owns authority.** Tools delegate to `ctx.agentTeams`, which enforces Lead authority and revision checks; the adapter adds no weaker path.



### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, removed-key rejection, Team policy and conditional task and draft tools |

### Policy and tools

One plugin registration provides a dynamic `team:policy` section and conditional task and draft tools. Each provider reads the caller’s root Session selection, including fork children. An unavailable root disables Team tools and guidance. Tree authority comes from `ctx.subagents.rootOf(agent)`; task owners remain Session ids in `ctx.agentTeams`. Owner arguments resolve through `ctx.subagents.resolveName()`, which grants no authority. Results replace the saved `ownerId` and `ownerName` fields with `owner: ownerName ?? ownerId`. Displaying a task or editing its content requires no descendant catalog reads. Identity, discovery, communication, and waiting belong to [subagent controls](../../subagent/tool-subagent-control/README.md) and remain unchanged when Team mode switches. The subagent runtime delivers final results.

### Scoped registration and teardown

Tool `when` conditions resolve at step preparation, including the first step of new, forked, and resumed Agents. Policy text is evaluated during prompt assembly. An already prepared step retains its tool selection, but task operations check the current mode before starting. Plugin disposal removes all registrations through their owning effects.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the domain service to the exact schemas and the decisions behind the design.

- [agent-team package](../agent-team/README.md) — the `ctx.agentTeams` domain service behind these tools.
- [Agent Teams subsystem](../../../docs/subsystems/agent-team.md) — durable Team types and service API.
- [Subagent control tools](../../subagent/tool-subagent-control/README.md) — messaging, listing, interruption, and inbox waiting.
- [Generated tool catalog](../../../docs/tool-catalog.md#oceanocean-tool-agent-team) — every tool schema the model receives.

-----

<a id="model-experience"></a>
## Model Experience

### Team policy system prompt

#### What the model sees

Every Team member's system prompt carries one `team:policy` section; the Lead and every teammate see the same text:

##### Team policy

```markdown
Agent Teams is available in this session.

Check your working directory before starting. Members in separate checkouts see different files. For commit review use the task headSha and verify HEAD in the assigned checkout. Split write work into disjoint scopes, record expected write scopes on shared tasks, and use task dependencies when work must be ordered. Write-scope overlap is advisory, not a lock.

Use the names returned by subagent, subagent_fork, or list_agents as owner when assigning or filtering shared tasks. The root can reassign tasks to itself or any continuable descendant; other agents claim ready tasks themselves. Shared-task workflow is list, get, claim with the current revision, perform the work, then complete. Task readiness never starts an owner. The root agent must wait for required teammates before giving the final answer.

Task changes do not end wait_agent calls, add inbox messages, or start idle agents. Use send_message when another agent needs to act on a task.
```

#### Token effect

The section is a fixed cost on every request of every Team member.

#### KV Cache effect

The text is identical for the Lead and every descendant and does not change while the plugin stays loaded, so it keeps a stable system-prompt prefix, including between a parent and its `subagent_fork` child. Loading or unloading the plugin changes the system prompt of every member and invalidates their cached prefixes.

### Task tool schemas

#### What the model sees

The [generated tool catalog](../../../docs/tool-catalog.md#oceanocean-tool-agent-team) lists task and draft schemas. Active writer assignments determine whether an engineer also receives the local commit tool. Results are compact JSON views. Root-only reviewer assignment and root-only version decisions are enforced at execution, not through different schemas.

#### Token effect

Each request includes its available schemas. Tool results add compact JSON; `team_task_list` returns at most 100 tasks per page, and a draft snapshot, verdict, decision summary, or blocking list can add up to 16384 characters per bounded text to its single result. An owner name is usually shorter than the 36-character Session id it replaces.

#### KV Cache effect

A change in commit eligibility changes the engineer’s tool list and invalidates its cached prefix. Tool results append after the reusable prefix. Loading or unloading the plugin changes every member's tool list and invalidates their cached prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what the policy and tools cannot guarantee for a team. They are current package constraints, not a comparison with other collaboration surfaces.

- **Prompt policy is coordination, not confinement** — it cannot stop Bash or external processes from writing overlapping files.
- **Task authority needs a live root** — tool availability does not guarantee that the caller’s root remains available when an operation executes.
- **No Web controls** — browser task-board presentation is outside this runtime package.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
