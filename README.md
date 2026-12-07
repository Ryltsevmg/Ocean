<p align="center">
  <img src="docs/assets/readme/logo.svg" width="96" alt="Ocean logo">
</p>

# Ocean

English | [中文](README.zh.md)

<!-- USER_LANGUAGES_START -->
[Русский](README.ru.md) | [日本語](README.ja.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português](README.pt.md) | [한국어](README.ko.md)
<!-- USER_LANGUAGES_END -->

Desktop workspace for AI agents.

[![Release](https://img.shields.io/github/v/release/Ryltsevmg/Ocean)](https://github.com/Ryltsevmg/Ocean/releases/latest) [![License: MIT](https://img.shields.io/github/license/Ryltsevmg/Ocean)](LICENSE) ![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue)

[Website](https://oceanharness.com/en/) · [Download](https://github.com/Ryltsevmg/Ocean/releases/latest) · [Plugins](https://oceanharness.com/en/plugins/) · [User guide](docs/user/index.md) · [Русский](README.ru.md)

![Ocean main window](docs/assets/readme/hero.png)

Placeholder: the image above is not a product screenshot. A capture of the main window is not in this repository yet.

Ocean runs an AI agent on your computer. You give it a task and some files, and you follow what it reads, plans and does in one chat. You bring your own model: an account or an API key from the provider you choose. Everything else comes from plugins.

Ocean is a developer preview. Read the [safety notice](SAFETY.md) before you run it.

## What Ocean does

- Describe the result you want, attach files or links, and come back to saved sessions later.
- Add a provider under Settings → Models. Access to the models and their price depend on the provider you pick.
- Install plugins from the catalog. The published index lists 76 plugins, including Super Agent and Browser control. [Plugin pages](https://oceanharness.com/en/plugins/).
- You choose which sites and apps Ocean may reach. Logins and other manual steps stay yours.

## Install

| System | File on the [latest release](https://github.com/Ryltsevmg/Ocean/releases/latest) | Signed |
|---|---|---|
| macOS, Apple silicon | `ocean-<version>-mac-arm64.dmg` | Developer ID, notarized |
| Windows x64 | `ocean-<version>-win-x64-unsigned.exe` | No. Windows SmartScreen shows a warning |
| Linux x64 and arm64 | `ocean-linux-x86_64.AppImage`, `ocean-linux-arm64.AppImage`, `ocean-<version>-linux-x64.tar.gz`, `ocean-<version>-linux-arm64.tar.gz` | No |

There is no build for Intel Macs yet. Compare the download with `SHA256SUMS` from the same release. The release also includes `ocean-<version>-store-x64.appx` for Microsoft Store submission. That package is unsigned locally and is not a local installer.

## First run

1. Install the app and open it.
2. Open Settings → Models and add your provider.
3. Create a session and describe your first task.

Step by step: [quick start](https://oceanharness.com/en/start/).

## Ocean Pass

Ocean Pass is a separate paid service by the author of Ocean. It gives one OpenAI-compatible API key, with payment in rubles and closing documents for sole proprietors and companies in Russia.

Ocean works with it as with any OpenAI-compatible provider. Under Settings → Models, choose Add model provider, then Custom model API, and enter the base URL `https://oceanpass.ru/v1` and your key. Ocean Pass is not built into Ocean, and Ocean runs with any other provider as well. [oceanpass.ru](https://oceanpass.ru/?utm_source=github&utm_medium=readme&utm_campaign=ocean-readme)

Placeholder: a capture of Settings → Models on that form is not in this repository yet.

## Where Ocean comes from

Ocean is an independently maintained derivative of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), originally developed by DeepSeek. Modifications do not imply upstream endorsement. Copyright notices and dependency licenses are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Documentation

- [User guide](docs/user/index.md)
- [Architecture](docs/architecture.md)
- [Contributing](CONTRIBUTING.md)
- [Safety](SAFETY.md)
- [Brand guidelines](docs/brand-guidelines.md)

The verification workflow in [GitHub Actions](.github/workflows/) runs on pull requests and pushes to main. Releases are tagged `ocean-v<version>`. Packaging is a manual step that depends on the packaging machine's configuration: macOS packages are signed with a Developer ID and notarized, Linux AppImages come from the [ocean-release-linux](.github/workflows/ocean-release-linux.yml) workflow, and the procedure for every platform belongs to the [Desktop packaging guide](apps/desktop/packaging/README.md). Packages reach the update feed only through an explicit upload, so a local build is never an update channel.

## Feedback

Report reproducible bugs through [Ocean issues](https://github.com/Ryltsevmg/Ocean/issues), subject to repository access, or contact [Ocean support](mailto:support@oceanharness.com); the [Telegram support bot](https://t.me/oceanchatsupportbot) remains an additional channel. Never post tokens, private session logs or personal data in a public issue.

## License and acknowledgements

[MIT](LICENSE). Source origins, retained copyright notices and dependency terms are documented in [Third-party notices](THIRD_PARTY_NOTICES.md).
