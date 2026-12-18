---
section: Added
---

- **Knowledge Bases:** Sync authorized YouTube captions from playlists or a channel’s uploads and open search results at the relevant time in the video. Sync prefers uploaded captions over automatic ones and continues past deleted videos. Revoking the Knowledge Base’s Connection grant immediately hides its synced documents from search, the document list and its summary. Uploads and Workflow documents stay visible. Restoring the grant makes the synced documents visible again without a sync.
- **Postgres executor:** `stream()` now reports errors in later batches consistently with `query()`. SQLSTATE class 42 returns `query_rejected`, and class 28 raised by the query returns `failed`.
