---
kind: upgrade-guide
description: "DeepSeek Session-log upload now requires explicit enablement."
---

# DeepSeek Session-log upload defaults off

English | [中文](guide.zh.md)

## Change

In 1.1.3, `session-log-deepseek` uploaded Session logs by default when its `enabled` setting was omitted. It now defaults to `false`. Profiles that explicitly set `enabled: true` or `enabled: false` retain their configured behavior. When enabled, the log includes canonical event data, including tool results and secrets, without redaction and is sent to the built-in DeepSeek adapter's configured API address, which can be a third party or HTTP.

## Migration

1. To continue uploading, enable **Settings → General → Send session logs with DeepSeek API requests**, or for a non-Desktop profile add the following row to `$OCEAN_HOME/profiles/<profile>/cordis.patch.yml`:

   ```yaml
   - id: session-log-deepseek
     config:
       enabled: true
   ```

   A patch replaces the row's whole config; retain any other configured fields such as `maxBytes`. Home patches and command-line overlays have higher precedence.
2. Confirm the switch is on. For a non-Desktop profile, you can instead inspect the `session-log-deepseek` row with `ocean --profile <profile> --dump-config` and confirm the effective patch sets `enabled: true`; for Desktop, use the UI.
3. To keep upload disabled, no change is needed when no layer sets `enabled` or when the effective value is explicitly `false`. An existing effective `enabled: true` remains enabled: turn off the switch or replace it with `enabled: false` in the effective configuration layer, retaining other fields. A higher-precedence home patch or command-line overlay can override the profile setting and prevent a conflicting UI write; change that layer instead.
