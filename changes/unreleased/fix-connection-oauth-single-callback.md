---
section: Changed
---

- **Connections:** An OAuth sign-in sends one redirect URI per instance, `<publicUrl>/api/v1/connections/oauth/callback` (`connections.oauth_complete`). An OAuth app is registered with it once and serves every Connection that uses the app, so a second Connection on the same app no longer fails at the provider with an invalid redirect URI. The callback finds the Connection by the state's setup session, never by the address. The install form and the Connection's page show this address. A client the instance registers by Dynamic Client Registration keeps its Connection's own address, `/api/v1/connections/:name/oauth/callback` (`connections.oauth_complete_connection`), so a code of its server cannot complete another Connection's sign-in. That address also completes sign-ins started before the upgrade. The admin-consent link sends the administrator back to the instance's address too.
- **Deployment:** Add `<publicUrl>/api/v1/connections/oauth/callback` to the redirect URIs of each OAuth app the instance uses, managed clients included, before people sign in again. The addresses registered per Connection can stay until every Connection has signed in again.
