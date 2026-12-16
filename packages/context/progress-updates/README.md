---
description: "Ask the agent to tell the user what it just found or finished and what it will do next."
kind: "package-reference"
---

# @ocean/ocean-progress-updates

English | [中文](README.zh.md)

## Summary

`ocean-progress-updates` adds a system-prompt section asking the agent to send the user a short update before starting work and at natural checkpoints instead of working silently until the end.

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

The shipped Web Standard preset and the default SDK application mount this row. Disable the row in a preset or profile patch to turn off the guidance.

```yaml
- id: progress-updates
  name: '@ocean/ocean-progress-updates'
```

<a id="understand-the-implementation"></a>
## Understand the implementation

The plugin registers the `behavior:progress-updates` system-prompt section at the centrally allocated `BEHAVIOR_PROGRESS_UPDATES` order in its mounting scope. Unloading the row removes its registration. No configuration is accepted.

<a id="further-exploration"></a>
## Further Exploration

- [System prompt assembly](../../../docs/subsystems/system-prompt.md)

<a id="model-experience"></a>
## Model Experience

### Progress updates

#### What the model sees

The section follows the deployment persona prefix.

##### Progress update instructions

```markdown
Send the user a 1–2 sentence update before starting and at natural checkpoints so they can follow along. Say what you just found or finished, and what you're doing next.
```

#### Token effect

The fixed text adds input tokens to requests in scope.

#### KV Cache effect

The text stays stable across steps so the prefix remains reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The model chooses when to send each update and what to say.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
