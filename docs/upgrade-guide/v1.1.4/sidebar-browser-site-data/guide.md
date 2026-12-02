---
kind: upgrade-guide
description: "Persistent cookies and site storage in local Desktop Browser tabs now survive application restarts."
---

# Desktop Browser retains site data after restart

English | [中文](guide.zh.md)

## Change

Earlier versions discarded cookies and site storage from local Desktop Browser tabs when Ocean quit. A workspace now retains persistent cookies and site storage across restarts, so a site can keep you signed in. Sites still control cookie expiry. Each ungrouped Session has its own storage.

## Migration

1. To remove site data, open a Browser tab in the affected workspace or ungrouped Session. Open **Browser menu**, choose **Clear site data**, then confirm. This clears data for every site in that workspace or ungrouped Session.
2. Reopen a site that used a persistent login cookie and check that it asks you to sign in. For browsing history and saved logins, use their separate removal actions in the [Browser menu](../../../../packages/client/ui-sidebar-browser/README.md#browser-menu).
