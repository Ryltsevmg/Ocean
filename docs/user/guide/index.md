# Use the Web UI

English | [中文](index.zh.md)

<!-- USER_LANGUAGES_START -->
[Русский](index.ru.md) | [日本語](index.ja.md) | [Español](index.es.md) | [Français](index.fr.md) | [Deutsch](index.de.md) | [Português](index.pt.md) | [한국어](index.ko.md)
<!-- USER_LANGUAGES_END -->

Start the Web UI through the [root README](../../development.md); the command prints its URL. This guide begins after that server is running. The `ocean` process uses its invoking directory as the default filesystem location, but a fresh Web UI has no selected workspace until you add one.

## Configure a model

Open **Settings → Models** and choose a model provider; the [model configuration guide](./providers.md) covers the supported providers and custom OpenAI-compatible endpoints. For a DeepSeek route, enter your [DeepSeek API key](https://platform.deepseek.com/) and save it. The model route becomes usable immediately without restarting the server.

## Choose a workspace

Click **Choose workspace**, add the project directory where you started `ocean`, and select it. The session composer remains unavailable until a workspace is selected.

## Run a task

Start a session and send:

> Summarize this repository and identify its main packages.

The agent can read and edit workspace files, run commands, delegate work, and maintain a plan. The Web UI asks before operations that require approval under the active permission policy.

## Change appearance, work in teams, and connect devices

Open **Settings → Themes** to choose a color theme, and **Settings → General** to switch between light, dark, and system appearance and set the text, code, and terminal fonts and sizes. The **Agent presets** settings section chooses the default preset for new chats and, per project, a project default preset, **Team setup**, and confirmed project notes. In a chat, the model and reasoning menu's **Enable agent teamwork** switch turns on the shared task board. On Desktop, **Devices** in the sidebar and **Connect to remote Host** in the application menu manage saved Hosts, **Connect phone**, and **Start Relay**; the [remote Host cookbook](../../cookbook/deploying-remote-host.md) covers running and administering a Host.

## Continue

- [Configure models](./providers.md)
- [Configure a network proxy](./network-proxy.md)
- [Use MCP memory](./mcp-memory.md)
- [Schedule reminders](./schedule.md)
- [Use the Python SDK](./python-sdk.md)
- [Publish the Web UI behind a reverse proxy](./public-deployments.md)
- [Uninstall Ocean Desktop](./desktop-uninstall-cleanup.md)
- [Use other CLI modes](../../../apps/cli/README.md)
- [Develop a plugin](../develop/basic/index.md)
