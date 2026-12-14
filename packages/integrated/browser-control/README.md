---
description: "Connect a Chrome profile to Ocean through a local relay."
kind: "package-reference"
---

# @ocean/ocean-browser-control

English | [中文](README.zh.md)

## Summary

Use an existing Chrome profile to browse approved HTTPS sites with Ocean. You control pairing and site access. The embedded Desktop sidebar remains independent.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Open **Settings → Browser → External browser control** on macOS or Linux. Install the Ocean extension from the Chrome Web Store, then choose **Connect**. Opening Settings reads the current configuration. It does not pair a browser, grant site permissions or launch a relay.

**Disable browser tools** asks for confirmation before stopping browser operations. The Desktop sidebar uses an independent embedded browser, which remains available. The Web app supplies both Host rows and the settings panel. No separate Ocean package installation is needed.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Connection and lifetime</summary>

The Host checks local relay registrations and saves the selected address and browser ID only after the relay confirms the pairing. If several relays are available, select one. Authorization stays in the Chrome profile. The private token file stays on the Host.

</details>

<a id="model-experience"></a>
## Model Experience

### External browser tools

#### What the model sees

When enabled, the [provider](src/runtime.js) supplies browser guidance and `ocean_browser_` tools for navigation, snapshots, clicks, text input and human handoff. Results can include page text.

#### Token effect

Guidance and tool definitions add input tokens. Snapshot size determines how much page text enters the conversation.

#### KV Cache effect

Changing the available tools can change the cached prefix. Page results extend the conversation.

## Known Limitations and Deferred Work
<a id="known-limitations-and-deferred-work"></a>

- **Shared logins:** the Chrome profile shares existing logins across sessions. Hand control to the user for passwords, codes and payment details.
- **Uncertain results:** a timed-out action may have completed. Check the browser before retrying in a new session.

MIT. See [LICENSE](LICENSE).

<a id="dev-note"></a>
### Dev Note

None.
