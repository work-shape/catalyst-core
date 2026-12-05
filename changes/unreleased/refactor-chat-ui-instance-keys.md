---
section: Changed
---

- **Chat UI:** every query key is written once, in `shared/api/query-keys.ts`, and reached through `useInstance().keys`, which also gives the instance's API client. Invalidations name a registry entry instead of repeating a prefix. The `authScope` parameter, always `"standalone"`, is gone from chat-ui hooks, helpers and `SettingsPageContextValue`; keys no longer carry it. A lint rule refuses array-literal query keys elsewhere in chat-ui. No behaviour changes.
