---
section: Added
---

- **Knowledge Bases:** Sync authorized YouTube captions from playlists or a channel’s uploads and open search results at the relevant time in the video. YouTube Connections now support OAuth sign-in with a Google client ID so sync can refresh expiring access tokens automatically. If YouTube rejects an access token before it expires, sync refreshes the token and retries the request once. Sync reports an authorization failure if YouTube refuses the refresh or rejects the new token. By default, sync lists videos once a day at 02:00 in the instance’s time zone. Sync prefers uploaded captions over automatic ones and continues past deleted videos. Revoking the Knowledge Base’s Connection grant immediately hides its synced documents from search, the document list and its summary. Uploads and Workflow documents stay visible. Restoring the grant makes the synced documents visible again without a sync.
