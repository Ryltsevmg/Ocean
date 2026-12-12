# Browser use

English | [中文](browser-use.zh.md)

Browser use lets a model inspect and operate web pages through a configured provider. OCEAN owns the task loop; the provider supplies browser operations and keeps browser state across turns of one live Session.

## Provider registration

Mount [`ocean-browser-use`](../../packages/browser-use/browser-use/README.md) and one provider in the same composition. The shared service registers only a name and rejects any second provider, including another instance with the same name. It has no common browser-operation methods, browser resources, or model-controlled selector, and adds no model-visible content of its own.

Configuration selects the provider; the model cannot switch providers at runtime. A provider owns its tools, result rendering, image support, configuration, and browser resources, and enforces Session isolation for the browsers it holds. Provider tools use the normal OCEAN execution pipeline and Session log.

<a id="desktop-in-app-provider"></a>

## Desktop in-app provider

The local Desktop Host installs `browser_*` tools after its profile starts. The person can share up to eight right-Sidebar Browser tabs with one Session's Agent and revoke access per tab. Electron main owns the guests and validates commands for the active shared tab. The tools return bounded text observations or a screenshot attachment. The Desktop provider registers itself when the browser-use service is free. Its tools remain available when another provider holds the registration. [Desktop provider](../../packages/browser-use/tool-browser-desktop/README.md).

<a id="desktop-roadmap"></a>

## Desktop roadmap

Phase 1 is implemented: one explicitly shared Sidebar tab per Session, semantic snapshots with element refs, click and ordinary text fill, navigate/back/forward/reload, secret-field refusal, and bounded observations. Phase 2.1 is implemented: `browser_screenshot` captures one bounded viewport PNG, downscaled and byte-capped by plugin config, stored through the attachment service and returned as a durable image reference. Phase 2.2 is implemented: bounded press_key/scroll/select/check primitives, Page-only JavaScript dialog observation and answering, and an opt-in `confirmActions` approval barrier for mutating actions. Phase 2.3 is implemented: up to eight shared tabs per Session with browser_tabs/browser_tab_select over the active tab; closing and unsharing stay human-only. Phase 3.1 is implemented: shared-tab downloads are captured under the application's userData and listed by `browser_downloads` (private tabs keep downloads blocked), and `browser_upload` answers file choosers only for paths under `uploadAllowedRoots` (empty by default). Phase 3.2 is implemented: `browser_console` and `browser_network` read bounded recent console lines and request records collected through the Page, Runtime, and Network CDP domains of the shared guest's single debugger. Phase 3.3 is implemented: `browser_handoff` returns the active tab to the person with a message, refuses other actions until Resume, and resolves with the page tree afterward. Shared native tabs support [element comments and optional screenshots](../../packages/client/ui-sidebar-browser/README.md#desktop-agent-sharing). Phase 3 adds allowlisted downloads and uploads, scoped console/network inspection, and annotation/handoff parity with the Codex in-app browser. Each phase keeps the per-tab opt-in and the Host/main separation; no phase exposes arbitrary JavaScript to the model.

[Sidebar Browser](../../packages/client/ui-sidebar-browser/README.md#browser-menu) describes history, cookies and saved logins.

Planned browser work includes these controls.

- **Browser settings.** Add a browser preferences page with an enable switch, separate link-opening destinations for ordinary links and localhost, and a setting to show the full URL.
- **Import and autofill.** Let the person choose a source browser and which data to import, including cookies, before starting an import. Add a manager for editing saved logins across sites, contact autofill and an extension manager.
- **Handoff.** Let the person choose how the browser requests consent or hands control back when a site presents a CAPTCHA.
- **Downloads.** Support user-initiated downloads, a default download folder, a prompt to choose the destination for each download, and a download history.
- **Site and Agent permissions.** Add camera and microphone controls, explicit Agent access to browsing history, WebMCP permissions, and per-site overrides for navigation and downloads.
- **Developer access.** Evaluate an explicit developer setting for full Chrome DevTools Protocol (CDP) access and how a person can revoke it.
- **Browser menu.** Add find in page, print, zoom, device emulation and a user-facing screenshot command.

## Lifetime

A provider retains its registration while it stops admitting tool calls, closes its resources, and awaits owned work; `ctx.browserUse.providerName` reports that name until release. A plugin that fails startup disposes its attempted registration. Cancellation cannot undo a browser action already delivered, and separate OCEAN processes stay outside one provider's reservation.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxbrowseruse--browseruseregistry"></a>

### `ctx.browserUse` — `BrowserUseRegistry`

Owns one optional provider registration in the shared browser-use service.

```ts cordis-catalog
/**
 * Reserve the sole provider slot until the contribution is disposed.
 * A second registration fails even when it repeats the current name. Providers
 * must stop their tools and await owned work before releasing this registration.
 * @param name - provider-owned name used in registration diagnostics.
 * @returns the effect disposer for this exact registration.
 */
register(name: BrowserUseProviderName): () => Promise<void>
```

Source: [`packages/browser-use/browser-use/src/index.ts`](../../packages/browser-use/browser-use/src/index.ts)
<!-- END GENERATED cordis-surface -->
