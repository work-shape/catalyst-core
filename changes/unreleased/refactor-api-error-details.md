---
section: Changed
---

- **API client:** `ApiError` reads a refusal's error envelope once, field by field against the contract's error schema, and carries its `details` as an object and `details.reason` as `reason`. A field the schema refuses is left out and hides none of the others. The chat interface reads refusals from these instead of parsing `payload` by hand; what it shows is unchanged.
