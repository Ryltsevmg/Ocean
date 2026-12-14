---
description: "Transcribe recordings locally with HEX and multilingual Whisper models."
kind: "package-reference"
---

# @ocean/ocean-experimental-speech-to-text-hex

English | [中文](README.zh.md)

## Summary

This provider recognizes speech with a local [HEX](https://github.com/anomalyco/hex) service. HEX is a separate installed application on macOS, Windows, and Linux; the provider launches its CLI as `hex service --embedded`, keeps the child alive as the model host, and never captures audio itself. Recording stays in the Host, so the microphone permission still belongs to Ocean.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The default model is Whisper large-v3-turbo: approximately 99 languages with automatic detection, about 886 MB of Q8 weights. `parakeet_v3` covers 25 European languages (including Russian and Ukrainian) with detection, `gigaam_v3` is Russian-only, and `sense_voice_small` is the five-language SenseVoice model. The provider publishes the selected model's language hints, including `auto` when the model detects speech language.

Install HEX from [anomalyco/hex](https://github.com/anomalyco/hex) and leave the default `executable` (`/Applications/Hex.app/Contents/MacOS/hex` on macOS, `hex` elsewhere) or configure an absolute path. Activation registers the provider without starting the helper; the first preparation starts it, reads the loopback handshake from stdout, verifies the API version is `2`, and keeps the child's stdin open as its lifetime lease.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Connection and lifetime</summary>

Preparation calls `GET /models` and then `POST /models/{id}/prepare`, forwarding the service's `downloading`, `verifying`, and `loading` events into the Host preparation state. The helper downloads and verifies the model itself; this provider has no `downloadSources` choice. Transcription sends the complete WAV to `POST /transcriptions` with the selected language and maps `transcript` and `durationMs` into the provider-neutral result.

Cancellation closes the HTTP request and stops the helper, because HEX documents that aborting HTTP cannot interrupt native inference. Idle periods above `idleTimeoutMs` stop the helper and release its resident model; the next recording starts a new helper and warms the model again.

</details>

<a id="model-experience"></a>
## Model Experience

### Dictation draft

#### What the model sees

The provider returns `Transcript` to the caller. The model receives only text the user submits, not the recording.

#### Token effect

Only the submitted text costs input tokens. Local inference adds none.

#### KV Cache effect

Editing a draft does not change the cached prefix. Sending it appends a user message.

## Known Limitations and Deferred Work
<a id="known-limitations-and-deferred-work"></a>

- HEX must be installed and its `apiVersion` must stay `2`.
- The provider cannot bundle or install HEX; a missing executable fails preparation with the configured path.
- The first Whisper preparation downloads about 886 MB and may take minutes.
- `@kitlangton/hex` is not used: the provider speaks the documented loopback API directly, so the Host keeps the process lifetime and adds no npm dependency.
- The catalog's language list is mirrored for provider metadata; the helper remains the authority and rejects an unsupported hint.

<a id="dev-note"></a>
### Dev Note

None.
