---
description: "Platform version records and local qualification for the Electron updater adapter."
---

# Electron updater compatibility

English | [中文](README.zh.md)

The adapter in `src/updates/electron-updater/` owns library channel policy, cache retirement and Electron HTTP handling. This qualification calls that adapter directly; coordinator, configuration and UI regressions belong to ordinary tests.

Manually dispatch the [Windows workflow](../../../../../.github/workflows/ocean-package-windows.yml) on a branch other than `main` to run the native Windows test and the Node version check. Include the verified macOS record in the branch. The workflow retains the resulting JSON for seven days. Dispatching on `main` builds an installer instead. `verified-versions.json` records the installed Electron, electron-updater and its builder-util-runtime versions separately for Windows and macOS. Missing records, `null` (pending qualification), and version mismatches all fail the check. Git retains prior records. The version comparison alone requires no Electron process or network access.

After changing those dependencies, the adapter, or its qualification scripts, run on each affected native platform from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter @ocean/ocean-desktop exec install-electron
pnpm --filter @ocean/ocean-desktop run test:updates:channels --record
```

Workspace dependencies must already be built (`pnpm run build:artifacts` on a fresh checkout). The final command rebuilds Desktop, runs Electron without opening a window, and records only the current platform after successful exit. Commit the JSON change with the dependency or adapter change. Omit `--record` to test without changing records. The lightweight check compares versions only; unchanged versions do not certify modified adapter code.

The fixture uses a private temporary directory and loopback HTTP feed with inert payloads. It checks channel filenames, downgrade rejection, staging eligibility, downloaded-cache retirement, rejection of obsolete cache by a new updater instance, and macOS proxy closure. It never executes an installer or contacts a production feed. Dependency installation can require external network access. A 30-second watchdog bounds Electron startup, tests and exit; timeout or failure never updates records. Signed installation and application restart remain separate qualification work.
