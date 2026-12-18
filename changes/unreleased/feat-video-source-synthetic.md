---
section: Added
---

- **Knowledge Bases** can use the opt-in `youtube_synthetic` Connection on development and staging instances to check playlist sync, timed citations and source removal with invented captions. Registration requires both build opt-in and an explicit private egress entry for `https://127.0.0.1:65535`. The connector never contacts YouTube and is unavailable in production. Before copying a staging database to production, remove the synthetic source and publish the Knowledge Base to hide synced passages.
