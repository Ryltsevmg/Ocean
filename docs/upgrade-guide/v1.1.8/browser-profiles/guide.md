---
kind: upgrade-guide
description: "Desktop Browser now opens a shared profile across projects by default."
---

# Choose a Desktop Browser profile

English | [中文](guide.zh.md)

## Change

Desktop previously kept cookies and saved accounts per workspace and visits per Session. Native Browser tabs now start in a new profile shared across projects on the same Host. Previous data stays in its original profile. Websites can ask you to sign in again.

## Migration

1. To keep project isolation, open **Settings → Browser** and choose **Separate by project** before signing in or sharing tabs.
2. Save pending work and select **Reload window to switch profiles**. Reload other open windows too.
3. Open a previous Session and check **History** in the Browser menu. On a previously saved HTTPS site, check **Passwords and autofill** in a private tab.
