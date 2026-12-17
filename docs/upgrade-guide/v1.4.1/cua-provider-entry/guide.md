---
kind: upgrade-guide
description: "The root entry of @ocean/ocean-cua no longer exports installCua or the CuaConfig schema value; custom platform providers import them from two subpaths."
---

# `@ocean/ocean-cua` moves provider values to subpaths

English | [中文](guide.zh.md)

## Change

The root entry of `@ocean/ocean-cua` now exports only the `CuaAccess` service, the shared types, and its Client marker. `installCua` and the `CuaBackend` type moved to `@ocean/ocean-cua/provider`; the `CuaConfig` schema value and type moved to the existing `@ocean/ocean-cua/config` beside `CuaConfigFields`. A plugin package entry exports what the Loader loads, so these values left it. The three shipped providers (`cua-linux`, `cua-macos`, `cua-windows`) already import the new paths. Only a custom Computer Use provider that imports `installCua` or the `CuaConfig` value from the root entry is affected; its import fails to resolve after the upgrade.

## Migration

1. In the provider's entry, import `installCua` and `CuaBackend` from `@ocean/ocean-cua/provider`, and `CuaConfig` (value or type) together with `CuaConfigFields` from `@ocean/ocean-cua/config`. Remove `installCua` and `CuaConfig` from the root-entry import.
2. Declare `@ocean/ocean-cua` in the provider's `dependencies` or `peerDependencies` as before; the subpaths ship in the same package.
3. Start the Host with the provider mounted and confirm the Computer Use tools are registered; a provider that still imports from the root entry fails at load with an unresolved export.
