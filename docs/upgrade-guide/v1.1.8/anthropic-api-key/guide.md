---
kind: upgrade-guide
description: "Anthropic model connections no longer offer new Claude.ai OAuth sign-ins."
---

# Use an API key for new Anthropic connections

English | [中文](guide.zh.md)

## Change

The `anthropic` provider previously offered browser sign-in alongside API keys. Ocean now accepts API keys for new connections and retains sign-out for existing grants. The separate Claude Code subagent is unchanged.

## Migration

1. Open **Settings → Models** and edit `anthropic`. If an old account is signed in, sign out before replacing it.
2. Select the primary account or add an API key account. Enter an Anthropic Console API key and apply the change. Host operators can instead configure `ANTHROPIC_API_KEY` for the primary account.
3. Reopen the provider and check the connection. A successful model listing confirms that the credential can read the catalog.
