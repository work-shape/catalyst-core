---
section: Fixed
---

- **Knowledge Bases:** Removing the last source that uses a Connection revokes the Knowledge Base’s grant and records `permission.revoked` in the audit log. Moving the Connection to another workspace also drops the grant. Making it inactive or deleting it affects all its users. Narrowing or removing a source or losing access to its Connection immediately hides affected documents from search, the document list and summary, field extraction, Workflow `pending`, and live results in `source_items` and `locate`. Document and citation opens are blocked even on cache hits. With a grant, `source_items` still lists withdrawn items with names, paths, IDs and any origin link. Without a grant or after removal, only `locate` by source-item ID returns a tombstone with the source, item IDs, state and dates. Source status still shows counts and failure codes. Retries skip hidden documents. Uploads and Workflow documents remain available.

  Search and document listing check all relevant Connections in one batch per request. A workspace deny overrides a grant on the Connection or the whole instance. Publishers cannot add a source or change what it reads through an owner-only Connection, even if they own it. The ingestion principal cannot use that Connection.

  **Upgrade note** — If a Knowledge Base loses its source grant, synced documents stay hidden until someone republishes the Knowledge Base. They need permission to publish it and their own right to use the active Connection (`connection.use`). Availability or workspace membership alone isn’t enough. This restores visibility within the published boundary without a sync. Workflow `pending` does not replay changes older than or equal to `since` when access returns. Replay from before the gap to pick them up.

- **Knowledge Bases:** If a cited page disappears during a fetch, the reader receives `NOT_FOUND`. The `knowledge_base.page_fetched` audit event records `source_not_found` for a removed source, a deleted Knowledge Base or a withdrawn document whose source grant is still valid. If a narrower source boundary blocks access, the event records `source_unauthorized`. For a published source with a revoked grant, the audit records `source_unauthorized` even if the document was also withdrawn.

  Once the server starts checking why it discarded the fetch, the check continues even if the reader disconnects. If the check fails or times out, the server logs a warning and records `source_unauthorized`. If the reader aborts earlier, during the cache read after the fetch or during the cache write, the request ends without a `knowledge_base.page_fetched` event.

- **Data Stores:** When a statement failure prevents commit after the callback returns, Data Stores report the original failure. A failed commit still leaves the outcome unknown.
