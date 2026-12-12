---
description: "Right-Sidebar browser tabs for sandboxed HTTP(S) pages, including loopback services."
kind: "package-reference"
---

# @ocean/ocean-client-ui-sidebar-browser

English | [中文](README.zh.md)

## Summary

Browse HTTP(S) pages, including loopback services, inside independent right-Sidebar tabs. Web and remote Desktop Host views use an iframe. The local Desktop Host uses Electron `<webview>` with native navigation history and retained pages. Visited content runs without Electron or Node access.

Desktop Settings → Browser renders external connections above embedded browser profiles through `settings.browser.control`. The external Chrome extension uses its own browser profile.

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

Browser is disabled by default in Web profiles and enabled on Desktop. Enable the shipped entry through the Web profile patch to use it. Open **Browser** from the right-Sidebar guide and enter an HTTP(S) URL. Chat HTTP(S) links open here when the [link preference](../ui-chat/README.md) selects **In-App Sidebar**. A host name without a scheme becomes HTTPS. Public and loopback targets use the same default sandbox. Each guide action or delegated message-link activation creates another Browser tab.

### When to choose it

Choose Browser for a Web page that should remain beside the current Session. Choose [Document Preview](../ui-sidebar-documentpreview/README.md) for local files, and use the explicit external-browser action when a site refuses iframe embedding or needs browser capabilities this package withholds.

### Minimal configuration

The package has no plugin configuration. A Web profile enables the shipped entry through its profile patch:

```yaml
- id: ui-sidebar-browser
  disabled: false
```

Client plugins can open a tab through `ctx.sidebarRight.openTab('browser', { params: { url } })`. The optional URL passes the same validation as address-bar input before navigation.

The `browser.new` command opens a separate Browser page in the focused dock pane, replacing a guide and retaining existing content pages. From the conversation or a floating content page, it uses the active dock pane. Desktop defaults to Cmd+T on macOS and Ctrl+T on Windows; Windows and macOS Web use the [shortcut service’s platform defaults](../shortcuts/README.md); Linux Web leaves the command unbound. The guide button uses a blue globe and displays the effective shortcut inline without a duplicate tooltip.


The `/ports` command lists the Host ports Desktop forwards to this computer's loopback and opens the chosen one in a Browser tab as `http://localhost:<port>`. The list comes from the Desktop carrier ([`ocean-desktop`](../../../apps/desktop/README.md) forwards the ports named by `OCEAN_DESKTOP_FORWARD_PORTS`); the command is unavailable in Web and for a local Host, where nothing is forwarded.

The toolbar provides Back, Forward, Reload, Go, and Open in system browser. Iframe tabs offer a temporary sandbox toggle with an amber warning when disabled. Native Desktop tabs show the observed page title. After a restart, the tab shows its saved title and URL. Restore or Reload opens that address.

<a id="browser-menu"></a>
### Browser menu

**Phone preview** limits the page to 390 CSS pixels or the available width. **Restore full width** removes the limit without reloading. The device identity and touch behavior stay unchanged.

**History** lists the 100 most recently visited distinct addresses in the shared or named Desktop profile, newest first. Web and project mode retain separate histories per Session. Search the list, select an entry to open it, or clear the history. Other windows displaying the same history update when you visit a page or clear the list. Open tabs retain their Back and Forward navigation. Entries keep the origin and path and omit the query string and fragment. Native tabs record observed navigations. Iframe tabs can record addresses opened through the toolbar or by OCEAN.

**Passwords and autofill** is available in a private native tab on an HTTPS site. Enter the login in a form with one visible current-password field and choose **Save login from page** before submitting. Saving the same login updates it. Select a saved account for that exact origin to fill the form, then submit it yourself. You can also delete the account. Desktop uses the operating system's protected storage to encrypt saved logins locally. When protected storage is unavailable, Desktop cannot save or retrieve them.

**Settings → Browser** selects a shared profile across projects on the same Host by default. Create a named profile for another account or choose **Separate by project** for the previous workspace storage and isolated ungrouped Sessions. Reload each window to switch. No accounts move between profiles. Persistent cookies survive restart until expiry. **Clear site data** clears the current profile’s cookies and site storage while keeping passwords and history.

Settings lists sites with cookies. Removing a site can sign you out on related domains. Blocking Agent access revokes current grants for this profile. Allowing sharing again requires a fresh grant for each tab.

On supported Macs Desktop requests Touch ID to manage passwords and fill forms. Choose a Chrome password CSV to add new HTTPS accounts. Delete the plaintext export after import. The last 100 password actions show saves, fills and deletions. Only a site can confirm a successful sign-in.

<a id="desktop-agent-sharing"></a>
### Desktop Agent sharing

In a shared local Desktop tab, choose **Annotate**, select an element, enter a comment and choose **Add to draft**. The click stays in the picker. The draft receives the origin, path, a structural CSS selector and the comment. The selector can become stale as the page changes. **Attach screenshot** includes the entire visible page, including any visible account data. It starts unchecked. Review the draft before sending it. Escape cancels selection.

Local native tabs start private. **Share with agent** gives the current Session's Agent access to the page, including any site account already signed in there. A Session can share up to eight tabs. Switching off sharing cancels a pending handoff and discards queued commands and observations. The private controls become available once already-started actions finish. Closing the tab also revokes access. The Agent can operate shared pages through the [Desktop browser tools](../../../docs/subsystems/browser-use.md#desktop-in-app-provider). Password management requires a private tab.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Protocol policy

The address parser accepts HTTP and HTTPS, including loopback targets. It rejects `file:` URLs, script/data/blob input, embedded credentials, the OCEAN application origin, and malformed addresses. Document Preview owns local-file rendering.

### Iframe carrier

Web uses `sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox"` by default. The frame has no direct download or top-navigation flag. Popups leave the sandbox; in Web, an escaped popup retains its opener and can navigate the top-level application. The visited origin can use its own cookies and Web storage but a cross-origin target cannot read OCEAN DOM, storage, or API responses. The iframe sends no referrer and adds no package-owned Permissions Policy, so browser defaults and user grants apply. The toolbar can remove the sandbox for the current tab occurrence; the choice is not persisted. An unsandboxed page can navigate the top-level application under browser activation rules and use downloads, modal dialogs, and input locks. The package does not proxy or probe remote pages.

Web records toolbar submissions and typed tab opens. A navigation state machine treats the first iframe load for each controlled revision as known and a later load as proof that the page changed to an unreadable URL. In that unknown state the address is marked, Back, Forward, and external-open are disabled, and Reload returns to the last controlled URL. A remounted body reloads the latest application-known URL and uses its optional initial URL only before the first controlled target. History API and fragment changes that emit no iframe load remain invisible. An iframe `error` event displays a transient load-failure notice until the next controlled load without changing URL history.

### Controller

Each tab's `BrowserController` owns address validation, commands and explicit restoration. `BrowserFrame` supplies carrier-neutral navigation state; `IframeImpl` uses `BrowserNavigation`, while `ElectronWebViewImpl` observes Chromium history. `BrowserPresentation` owns physical DOM attachment. Slot injection supplies `useBrowserState` and plain callbacks, keeping provider objects and observables out of the React body.

`src/client/index.ts` registers the Browser feature. Its navigation, view, and Electron adapter live together under `src/client/browser/`; `view/` and `electron/` are internal parts of that feature, with page factories joining each navigation provider to its presentation.

Desktop's main process approves guest leases and enforces attachment, navigation and permission policy. Preload exposes only scoped Browser operations. Shared declarations use the standard `/types` export with `import type`; the Host and Client compile through separate tsconfig files. Desktop Browser tabs declare `keepMounted`, so Sidebar preserves their DOM across tab changes, Session switches, collapse and floating.

The page refresh shortcut calls the same reload operation as the toolbar. Its tooltip and ARIA key combination follow the effective binding. Desktop routes accepted shortcuts from an approved guest through its owning window; the focused webview must still carry that guest’s lease. Web leaves browser-reserved combinations unchanged.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Right Sidebar](../../../docs/subsystems/sidebar-right.md) — tab composition, navigation, and lifecycle.
- [Document Preview](../ui-sidebar-documentpreview/README.md) — local source, Markdown, images, HTML, and PDF rendering.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package registers no tool, prompt section, or Session event; the Desktop Host's optional `browser_*` tools are described under [Desktop Agent sharing](#desktop-agent-sharing).

#### KV Cache effect

No effect from this package; a browser tool result from the Desktop Host is ordinary Session content and enters the next model request once appended.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The isolation policy deliberately gives up some browser compatibility:

- Many sites refuse iframe embedding or need downloads or top-level navigation withheld from the frame by the default sandbox. An HTTPS application can also block public HTTP pages as mixed content. Disabling the sandbox trades its restrictions for compatibility but does not bypass mixed-content or private-network policy. The unsandboxed frame can navigate the top-level application under browser activation rules and use downloads, modal dialogs, and input locks. It does not isolate the visited origin's cookies per Browser tab or prevent an in-frame page from choosing its own next URL.
- In Web, a popup that escapes the sandbox retains its opener and can use that chain to navigate the top-level application. Desktop handles popup creation separately.
- A later iframe load reveals that navigation occurred but not the new cross-origin URL. History API and fragment changes may remain invisible; Web Back and Forward are unavailable after the state becomes unknown.
- Browsers conceal many iframe failures for security: DNS, TLS, mixed-content, CSP, and `X-Frame-Options` failures may emit `load` or no actionable event instead of `error`. The load-failure notice is best-effort.
- Saved title and URL survive reloads and plugin unload while the tab remains in Sidebar's layout. Closing the tab removes its checkpoint. Restart restoration does not recover page memory, unsaved forms or Chromium's history stack.
- Local files are rejected and remain owned by Document Preview.
- Native guest permissions and native popups are denied. Approved HTTP(S) popup requests open Sidebar tabs. Host-address filtering covers the OCEAN Host address and its loopback aliases. Other private networks can remain reachable.
- Agent sharing requires a local native tab. Retry a failed share request explicitly.
- Private tabs block downloads. The [Desktop roadmap](../../../docs/subsystems/browser-use.md#desktop-roadmap) covers user downloads, permission settings and other planned browser controls.
- A page can change or spoof `data-ocean-agent-ref`; refs are best-effort identifiers, not authorization. The Agent must re-read after navigation, and consequential actions still rely on the person's awareness rather than an enforced confirmation step.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
