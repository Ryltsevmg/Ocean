# Package and install a plugin

English | [中文](publish.zh.md)

The previous tutorials loaded a local plugin through a `--patch` overlay. This tutorial packages it as an installable **bundle**, installs it into a **profile** with `ocean plugin add`, and explains the layer order that determines the composed configuration. It assumes the `ocean` CLI is installed. Complete [plugin configuration](./config.md) first.

To use a fresh source checkout instead, complete the [run-from-source section](../../../development.md), keep this tutorial's `hello-plugin` directory at the repository root, and run the remaining `ocean ...` commands from there as `pnpm ocean ...`. See [source execution](../../../../apps/cli/reference/README.md#source-execution) for build and launcher behavior.

## Two concepts, two manifests

Installation is built on two concepts. Both are described by a `package.json`, but they carry different kinds of manifest under the `ocean` key, and they answer different questions:

- A **bundle** is an npm package that ships a configuration layer. Its manifest declares `ocean.bundle`, answering "what does this package contribute?": a patch file that inserts or overrides plugin rows.
- A **profile** is a directory under `$OCEAN_HOME/profiles/<name>` describing one runnable composition. Its manifest declares `ocean.profile`, answering "which bundles compose this setup, in what order?".

A bundle is what you author and distribute; a profile is what a user boots with `ocean --profile <name>`. Nothing is both.

### The bundle manifest

Create the package directory:

```sh
mkdir -p hello-plugin
```

```
hello-plugin/
├── package.json       # declares ocean.bundle
├── cordis.patch.yml   # the layer applied when a profile lists this bundle
└── index.js           # plugin modules the patch rows reference
```

Create `hello-plugin/package.json`:

```json
{
  "name": "ocean-hello-plugin",
  "version": "0.1.0",
  "type": "module",
  "main": "index.js",
  "files": ["index.js", "cordis.patch.yml"],
  "ocean": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

Create `hello-plugin/index.js` with the plugin entry point:

```js
export const name = 'hello-plugin'

export function apply() {
  console.log('[hello-plugin] plugin loaded!')
}
```

Create `hello-plugin/cordis.patch.yml`. The patch is a YAML array like the `--patch` overlays you wrote, except plugin rows reference the package by name instead of a relative source path so Node resolution finds the installed code:

```yaml
- insert:
    - id: hello
      name: ocean-hello-plugin
```

`patch` also accepts an ordered list of files, for example `["./base.patch.yml", "./web.patch.yml"]`; the launcher applies them in that order as one layer, and each file's relative plugin paths resolve beside that file. A package without the `ocean.bundle` declaration still installs, but only as a plain dependency: `ocean plugin` prints a warning and activates no layer. Use that package format for a library that plugin packages import rather than a plugin users enable.

Declare the OCEAN releases the bundle supports with an `engines.ocean` SemVer range, for example `"engines": { "ocean": ">=0.2.0 <0.3.0" }`. Installation and profile startup refuse a bundle whose range the running OCEAN does not satisfy; without `engines.ocean`, they check its `@ocean/ocean*` peer dependency ranges instead ([rule](../../../../packages/boot/app-boot/README.md#profiles)).

### The profile manifest

A profile directory holds two files:

- `package.json` — the profile's out-of-tree plugin dependencies (managed by pnpm) plus the `ocean.profile` manifest with its ordered `bundles` list.
- `cordis.patch.yml` — the user's own patch layer, applied after every bundle layer.

You never write a profile manifest by hand: `ocean --profile <name> --from-default-profile <template>` can create or reset one from a shipped application template, while `ocean plugin` creates a base-backed profile and maintains its installed bundle list. The [CLI behavior reference](../../../../apps/cli/reference/README.md#profile-boot) owns the creation rules; the next section shows the plugin path.

## Install into a profile

`ocean plugin --profile <name> <args...>` forwards to pnpm in the profile directory, so every pnpm verb works. From the directory that contains `hello-plugin`, install the package checkout:

```sh
ocean plugin --profile demo add ./hello-plugin
```

The first use initializes the profile (with `@ocean/ocean-base` as its first bundle), pnpm links the checkout, and `ocean` appends the bundle to `ocean.profile.bundles` because the package declares `ocean.bundle`:

```json
{
  "name": "ocean-profile-demo",
  "private": true,
  "dependencies": {
    "ocean-hello-plugin": "link:/path/to/hello-plugin"
  },
  "ocean": {
    "profile": {
      "bundles": [
        "@ocean/ocean-base",
        "ocean-hello-plugin"
      ]
    }
  }
}
```

To test the built bundle instead of linking a checkout, run `pnpm pack` in the bundle directory. In a separate or clean `demo` profile, install the resulting archive, replacing this example path with its absolute path:

```sh
ocean plugin --profile demo add /absolute/path/to/ocean-hello-plugin-0.1.0.tgz
```

The archive contains a snapshot of the packaged files. Edits to the checkout do not affect that installation until you pack and install a new archive; the linked checkout above follows local files.

A linked checkout keeps its own `node_modules`. Declare ocean packages whose instances the plugin must share with the host under both `peerDependencies` and `devDependencies`, as the harness packages do. At that manifest's lookup position, peers present in the running ocean's runtime resolution use the installation's copy; the devDependency copy serves your type checker and standalone tests. Keep independently versioned third-party dependencies and stateless ocean utilities under `dependencies`.

Ordinary linked imports follow Node's ancestor order and check each directory's current peer declarations. A nearer physical package wins before a higher peer declaration. A link target can lack `package.json`; ancestor peers still apply, even without a physical `node_modules` beside that manifest. Explicit `require.resolve(..., { paths })` is always native, including paths inside a profile. These rules are shared by npm, Desktop, and source launches; they apply to package-name and scoped queries, do not invalidate loaded modules, and do not validate peer version ranges.

Linking a broad checkout does not apply peer interception to the running installation's own package directories. Links whose targets stay inside the profile, including its pnpm store, remain profile-owned installation content rather than external linked roots. Overlapping external links do not change lookup order: each request still starts from its importer's directory.

Verify the layer without booting, then boot:

```sh
ocean --profile demo --dump-config   # shows a "# == ocean-hello-plugin" layer
ocean --profile demo
```

`ocean plugin --profile demo remove ocean-hello-plugin` removes both the dependency and the layer.

## The loading order

The effective configuration composes over an empty root by applying, in order:

1. Each bundle patch named in the profile's `ocean.profile.bundles` list, in list order — `@ocean/ocean-base` first, then each installed bundle in the order it was added.
2. The profile's own `cordis.patch.yml`.
3. The home-level `$OCEAN_HOME/cordis.patch.yml` — machine-local preferences shared by every profile.
4. Each `--patch <path>` overlay, in argv order.

App arguments are not another patch layer. A surface bundle can resolve them through an ordinary app-owned service, described below.

Later layers win per row, and a patch replaces a row's entire `config` value rather than deep-merging keys. Two consequences for bundle authors:

- Your patch can override rows from earlier layers by `id` — the same way [the `ocean-web-app` bundle](../../../../packages/bundle/web-app/cordis.patch.yml) overrides `ocean-base` rows — but must restate every key the row needs, not just the changed one.
- Users can override your rows in their profile's `cordis.patch.yml` without touching your package, so prefer configuration defaults users are likely to keep and let the schema carry the rest.

In-box bundle names always resolve from the ocean installation itself; pnpm manages only out-of-tree packages, so your bundle can rely on `@ocean/ocean-base` being present and current.

## Give a surface bundle its own command line

A bundle that defines a runnable app mounts an ordinary provider plugin:

```yaml
- id: hello-startup
  name: 'ocean-hello-plugin/startup'
```

The plugin exports `inject = ['cmdlineArgs']`, calls `parseCmdline` from [`@ocean/ocean-cmdline`](../../../../packages/boot/cmdline/README.md) with its own commander program, and provides its app-owned service from the program's action. The launcher hands every plugin the same immutable arguments after launcher flags, so app-specific flags need no launcher change and multiple plugins may parse the snapshot. The Loader row needs no launcher marker or special kind.

Rows configured by those arguments inject the provider's service and read it from their own `!!js` options, with the deployment value beside it as the fallback:

```yaml
- id: my-app
  name: '@example/my-app'
  inject: [myAppStartup]
  config:
    port: !!js ctx.myAppStartup.port ?? 8080
```

On `--help`, the provider publishes no service, so those rows never activate. Loader mounts the composition once, waits for each row's ordinary injections, and only then evaluates that row's `!!js` config against its injected context.

## Installing from GitHub: the build-script catch

Publishing to a registry is not required — users can install straight from a git host:

```sh
ocean plugin --profile demo add github:you/hello-plugin
```

But a git install fetches **sources, not built artifacts**: nothing runs your `build` script, so a TypeScript package arrives without its `lib/` output and fails to load. Two things must happen, one on each side:

- **The author** ships a `prepare` script — pnpm runs it after a git install — that builds the published entry points from source, self-contained: it must not assume dev-only context such as a sibling monorepo checkout. A dedicated tsdown config can transpile `src/` without project references or type checking.
- **The user** allowlists the build. pnpm ≥10 refuses to run a git dependency's `prepare` script until it is explicitly allowed, so the first `add` fails; `ocean` points at the fix — copy the exact package key pnpm printed into the profile's `pnpm-workspace.yaml`:

  ```yaml
  allowBuilds:
    ocean-hello-plugin: true
  ```

  and re-run the `add`.

Treat that allowance as **permission to execute the package's code on your machine at install time**, outside any sandbox the agent runs under. Only allow packages whose source you trust, and pin a commit (`github:you/hello-plugin#<sha>`) so a later push cannot silently change what runs.

If you would rather not ask users for the allowance, distribute built artifacts instead — neither form needs any build permission:

- **Publish to npm** with `lib/` built at `pnpm publish` time; `ocean plugin add your-package` then installs prebuilt code.
- **Ship a tarball** from `pnpm pack`; users run `ocean plugin add ./hello-plugin-0.1.0.tgz`.

## Next steps

- [Plugins and lifecycle](../framework/index.md) — the full plugin lifecycle
- [CLI behavior reference](../../../../apps/cli/reference/README.md) — exact layer precedence, flags, and profile mechanics
