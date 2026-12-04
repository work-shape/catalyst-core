---
section: Added
---

- **Connections:** a document source over HTTP shares its plumbing from `@work-shape/catalyst-connections`: `readSourceJson` reads an answer's JSON up to `SOURCE_JSON_MAX_BYTES` (16 MiB), `sourceRefusal` turns a refused status into the source's error (429 with its `Retry-After`, 401, 403, 404), and `encodePageToken`/`decodePageToken` carry its positions. No behaviour changes.
